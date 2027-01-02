#!/usr/bin/env node
// server.js — satu server: dashboard, /api/* (management), /v1/* (gateway key pool).
// Production-ready: health check, metrics, structured logging, rate limit,
// security headers, graceful shutdown, TLS opsional, backup ter-rotasi.
const express = require('express');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { spawn } = require('child_process');
const { createPoolStore, normalizeKey, normalizePool, normalizeSplit, normalizeModel, poolModels, normalizeBudget } = require('./lib/store');
const { createSettings, isValidClientId } = require('./lib/settings');
const { createGateway, normalizeEndpoint } = require('./lib/gateway');
const { createUsage } = require('./lib/usage');
const openapi = require('./lib/openapi');
const { loadConfig } = require('./lib/config');
const { createUpdateService, normalizeVersion } = require('./lib/update');
const { createLogger } = require('./lib/log');
const { createRateLimiter } = require('./lib/ratelimit');
const { createSecurityHeaders } = require('./lib/security');
const {
  scanClients,
  opencodeConfigPath,
  kiloConfigPath,
  ROUTER_PROVIDER_ID,
  ROUTER_ENTRY_NAME,
  ROUTER_NPM,
  CLIENTS
} = require('./lib/clients');

// Konfigurasi terpusat + fail-fast (memuat .env / .env.<NODE_ENV> bila ada).
const config = loadConfig();
const log = createLogger({ format: config.logFormat });
const APP_VERSION = require('./package.json').version;

// PORT bisa berubah saat fallback port otomatis (lihat server.listen di bawah).
let PORT = config.port;
const HOST = config.host;
const POOLS_PATH = process.env.POOLS_PATH ? path.resolve(process.env.POOLS_PATH) : path.join(__dirname, 'pools.json');
const SETTINGS_PATH = process.env.SETTINGS_PATH ? path.resolve(process.env.SETTINGS_PATH) : path.join(__dirname, 'settings.json');
const USAGE_PATH = process.env.USAGE_PATH ? path.resolve(process.env.USAGE_PATH) : path.join(__dirname, 'usage.jsonl');
const PID_FILE = process.env.KYKLOO_PID_FILE ? path.resolve(process.env.KYKLOO_PID_FILE) : path.join(__dirname, 'kykloo.pid');
const TEST_TIMEOUT_MS = config.testTimeoutMs;
const CLIENTS_CACHE_MS = 15 * 1000;
const PROXY_PORT = Number(process.env.PROXY_PORT) || 4000;
const PUBLIC_URL = config.publicUrl;
const MAX_BACKUPS = config.backupMax;
const SCHEMA_OPENCODE = 'https://opencode.ai/config.json';
const SCHEMA_KILO = 'https://app.kilo.ai/config.json';

const store = createPoolStore(POOLS_PATH, { maxBackups: MAX_BACKUPS });
const settings = createSettings(SETTINGS_PATH, { maxBackups: MAX_BACKUPS });
const usage = createUsage({ filePath: USAGE_PATH });
const gateway = createGateway({ store, settings, usage, providerFor: upstreamProviderId });
const { createAuth } = require('./lib/auth');
const auth = createAuth(settings);
const app = express();

/* ---------------- notifikasi update aplikasi (GitHub Releases) ---------------- */
const updateService = createUpdateService({
  appVersion: APP_VERSION,
  enabled: config.updateCheckEnabled,
  intervalMs: config.updateCheckIntervalMs,
  timeoutMs: config.updateCheckTimeoutMs,
  apiUrl: config.updateApiUrl,
  repo: config.updateRepo,
  root: __dirname,
  protectedPaths: [POOLS_PATH, SETTINGS_PATH, USAGE_PATH],
  log
});
const updateSseClients = new Set();
function sseWriteUpdate(res, data) {
  try { res.write('event: update\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (e) { /* koneksi putus */ }
}
function closeUpdateStreams() {
  for (const client of updateSseClients) {
    try { clearInterval(client.ping); } catch (e) { /* abaikan */ }
    try { client.res.end(); } catch (e) { /* abaikan */ }
  }
  updateSseClients.clear();
}
updateService.subscribe((state) => {
  for (const client of updateSseClients) sseWriteUpdate(client.res, state);
});

// Middleware produksi: JSON body → security headers → request log → rate limit.
app.use(express.json({ limit: '25mb' }));
app.use(createSecurityHeaders());
if (config.logRequests) app.use(log.requestLogger());
// Trust proxy: bila di balik reverse proxy (Caddy/nginx), set agar req.ip
// mengikuti X-Forwarded-For — rate limit jadi per-klien asli, bukan per-proxy.
if (config.trustProxy !== undefined) app.set('trust proxy', config.trustProxy);
const apiLimiter = createRateLimiter({ enabled: config.rateLimitEnabled, windowMs: config.rateLimitWindowMs, max: config.rateLimitMax });
// /v1: bentuk error 429 ikut konvensi OpenAI agar klien gateway tidak bingung.
const gateLimiter = createRateLimiter({
  enabled: config.rateLimitEnabled,
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitGateMax,
  errorBody: () => ({ error: { message: 'terlalu banyak permintaan — coba lagi setelah rate limit window', type: 'api_error', code: 'rate_limit_exceeded' } })
});
app.use('/api', apiLimiter.middleware);
app.use('/v1', gateLimiter.middleware);

/* ---------------- auth dashboard (password + sesi HMAC) ---------------- */
// Password MELINDUNGI dashboard + /api manajemen saja; token gateway /v1 tidak berubah.
// Belum dikonfigurasi (install pertama) → semua lewat (UI menagih password via gate);
// sudah dikonfigurasi → dashboard + /api butuh sesi login yang sah.
const AUTH_FREE_PATHS = ['/health', '/metrics', '/openapi.json', '/login', '/api/auth/status', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'];
app.use((req, res, next) => {
  const p = req.path;
  if (p.startsWith('/v1') || AUTH_FREE_PATHS.includes(p)) return next();
  if (!auth.isConfigured()) return next();
  const session = auth.sessionFromReq(req);
  if (session) { req.authSession = session; return next(); }
  if (p.startsWith('/api/')) {
    return res.status(401).json({ error: { message: 'belum login — kirim password via POST /api/auth/login', type: 'authentication_error', code: 'login_required' } });
  }
  return res.redirect(302, '/login?next=' + encodeURIComponent(p));
});

// Throttle login sederhana per-IP (anti brute-force): maks 10 percobaan / 15 menit.
const loginAttempts = new Map();
function loginThrottle(req) {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || rec.resetAt <= now) {
    loginAttempts.set(ip, { n: 1, resetAt: now + 15 * 60 * 1000 });
    return null;
  }
  rec.n += 1;
  return rec.n > 10 ? Math.ceil((rec.resetAt - now) / 1000) : null;
}
// Bersihkan entri kadaluarsa sesekali supaya Map tidak tumbuh tanpa batas.
setInterval(() => {
  const now = Date.now();
  for (const [ip, rec] of loginAttempts) if (rec.resetAt <= now) loginAttempts.delete(ip);
}, 60 * 1000).unref();

// safeNext: hanya path internal (/...) — cegah open-redirect ke domain lain.
function safeNext(next) {
  const s = String(next === undefined || next === null ? '' : next);
  return s.startsWith('/') && !s.startsWith('//') ? s : '/';
}

// Halaman login mandiri (HTML inline — tidak bergantung asset statis, jadi tetap
// bisa diakses tanpa sesi). Form → POST /api/auth/login → redirect ke next.
function loginPage(next) {
  const n = safeNext(next);
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Login — Kyklóo Proxy</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#0b1020; color:#e6edf7;
         font-family:ui-sans-serif,system-ui,'Segoe UI',Roboto,sans-serif; }
  .card { width:min(380px, calc(100vw - 32px)); background:#111831; border:1px solid #232d4d; border-radius:16px; padding:28px; }
  .brand { font-size:22px; font-weight:700; letter-spacing:-.5px; margin-bottom:4px; }
  .brand em { font-style:normal; color:#22d3ee; }
  .sub { color:#8b96b5; font-size:13px; margin:0 0 20px; }
  label { display:block; font-size:13px; color:#aeb8d4; margin:12px 0 6px; }
  input { width:100%; padding:10px 12px; border-radius:10px; border:1px solid #2a3557; background:#0b1020; color:#e6edf7; font-size:14px; }
  input:focus { outline:2px solid #22d3ee; border-color:#22d3ee; }
  .remember { display:flex; align-items:flex-start; gap:10px; margin:16px 0 0; cursor:pointer; user-select:none; }
  .remember input { width:auto; margin:2px 0 0; accent-color:#22d3ee; cursor:pointer; }
  .remember span { font-size:13px; color:#d5def5; line-height:1.35; }
  .remember small { display:block; margin-top:2px; color:#8b96b5; font-size:11.5px; }
  button { width:100%; margin-top:18px; padding:11px; border:0; border-radius:10px; background:#22d3ee; color:#06283d;
           font-weight:700; font-size:14px; cursor:pointer; }
  button:disabled { opacity:.6; cursor:wait; }
  .msg { min-height:18px; margin:10px 0 0; font-size:12.5px; color:#fda4af; }
</style>
</head>
<body>
  <form class="card" id="f" method="post" action="/api/auth/login">
    <div class="brand">Kykl<em>ó</em>o <span style="font-size:12px;color:#8b96b5">Proxy</span></div>
    <p class="sub">Masukkan password dashboard. Token gateway <code>/v1</code> tidak berubah.</p>
    <label for="pw">Password</label>
    <input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>
    <label class="remember" for="remember">
      <input id="remember" name="remember" type="checkbox">
      <span>Remember Me<small>Auto login di browser ini selama 30 hari. Jika tidak dicentang, login berakhir saat browser ditutup.</small></span>
    </label>
    <button id="btn" type="submit">Masuk</button>
    <p class="msg" id="msg" role="status"></p>
  </form>
<script>
  document.getElementById('f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btn');
    const msg = document.getElementById('msg');
    btn.disabled = true; msg.textContent = '';
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: document.getElementById('pw').value,
          remember: document.getElementById('remember').checked
        })
      });
      if (res.ok) { location.href = ${JSON.stringify(n)}; return; }
      let m = 'password salah';
      try { const d = await res.json(); if (d && d.error && d.error.message) m = d.error.message; } catch (_) {}
      msg.textContent = m;
    } catch (_) { msg.textContent = 'server tidak dapat dihubungi'; }
    btn.disabled = false;
  });
</script>
</body>
</html>`;
}

function parseRemember(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1;
  if (typeof v === 'string') return /^(1|true|on|yes)$/i.test(v.trim());
  return false;
}

app.get('/login', (req, res) => {
  if (auth.isConfigured() && auth.sessionFromReq(req)) return res.redirect(302, safeNext(req.query.next));
  res.type('html').send(loginPage(req.query.next));
});

app.get('/api/auth/status', (req, res) => {
  const sess = auth.sessionFromReq(req);
  res.json({
    configured: auth.isConfigured(),
    authenticated: !!sess,
    remember: !!(sess && sess.remember),
    sessionDays: auth.SESSION_DAYS,
    minPasswordLength: auth.MIN_PASSWORD_LEN,
    cookieName: auth.COOKIE_NAME
  });
});

app.post('/api/auth/setup', (req, res) => {
  const blocked = loginThrottle(req);
  if (blocked) return res.status(429).json({ error: { message: 'terlalu banyak percobaan — coba lagi setelah ' + blocked + 's', type: 'rate_limit_error', code: 'login_throttled' } });
  try {
    const remember = parseRemember(req.body && req.body.remember);
    const r = auth.setupPassword(req.body && req.body.password);
    const token = auth.login(req.body && req.body.password, { remember });
    res.setHeader('Set-Cookie', auth.sessionCookie(token, { remember }));
    res.json({ ok: true, configured: true, remember, sessionDays: auth.SESSION_DAYS, ...r });
  } catch (e) {
    const status = e.code === 'ALREADY_SET' ? 409 : e.code === 'WEAK' ? 400 : 500;
    res.status(status).json({ error: { message: e.message, type: 'invalid_request_error', code: String(e.code || 'auth_error').toLowerCase() } });
  }
});

app.post('/api/auth/login', (req, res) => {
  const blocked = loginThrottle(req);
  if (blocked) return res.status(429).json({ error: { message: 'terlalu banyak percobaan — coba lagi setelah ' + blocked + 's', type: 'rate_limit_error', code: 'login_throttled' } });
  const remember = parseRemember(req.body && req.body.remember);
  const token = auth.login(req.body && req.body.password, { remember });
  if (!token) {
    return res.status(401).json({ error: { message: 'password salah', type: 'authentication_error', code: 'invalid_password' } });
  }
  res.setHeader('Set-Cookie', auth.sessionCookie(token, { remember }));
  res.json({ ok: true, remember, sessionDays: auth.SESSION_DAYS });
});

app.post('/api/auth/logout', (req, res) => {
  // Cabut sesi saat ini (server-side) + cookie Max-Age=0 (client-side).
  const cur = auth.sessionFromReq(req);
  if (cur && cur.j) auth.revokeSession(cur.j);
  res.setHeader('Set-Cookie', auth.sessionCookie('', { clear: true }));
  res.json({ ok: true });
});

app.put('/api/auth/password', (req, res) => {
  const b = req.body || {};
  try {
    const remember = !!(req.authSession && req.authSession.remember);
    const r = auth.changePassword(b.currentPassword, b.newPassword);
    // sessionSecret baru → semua sesi lama gugur; beri klien ini sesi baru
    // dengan mode Remember Me yang sama seperti sesi sebelumnya.
    const token = auth.createSession('dashboard', { remember });
    res.setHeader('Set-Cookie', auth.sessionCookie(token, { remember }));
    res.json({ ok: true, configured: true, remember, ...r });
  } catch (e) {
    const status = e.code === 'BAD_CURRENT' ? 401 : e.code === 'WEAK' ? 400 : e.code === 'NOT_SET' ? 409 : 500;
    res.status(status).json({ error: { message: e.message, type: 'invalid_request_error', code: String(e.code || 'auth_error').toLowerCase() } });
  }
});

app.use(express.static(path.join(__dirname, 'public')));

/* ---------------- health & metrics (production readiness) ---------------- */
// /health: selalu jujur — cek pools/settings terbaca + folder usage writable.
// 200 bila semua ok, 503 (degraded) bila ada yang rusak.
app.get('/health', (req, res) => {
  const checks = {};
  let ok = true;
  try {
    const pools = store.read().pools;
    checks.pools = { status: 'ok', count: Object.keys(pools).length };
  } catch (e) {
    checks.pools = { status: 'error', message: String(e && e.message || e) };
    ok = false;
  }
  try {
    settings.read();
    checks.settings = { status: 'ok' };
  } catch (e) {
    checks.settings = { status: 'error', message: String(e && e.message || e) };
    ok = false;
  }
  try {
    fs.accessSync(path.dirname(USAGE_PATH), fs.constants.W_OK);
    checks.usage = { status: 'ok' };
  } catch (e) {
    checks.usage = { status: 'error', message: String(e && e.message || e) };
    ok = false;
  }
  const status = ok ? 'ok' : 'degraded';
  res.status(ok ? 200 : 503).json({
    status,
    app: 'kykloo',
    version: APP_VERSION,
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    checks
  });
});

// /metrics: format Prometheus text — mudah di-scrape Grafana/Prometheus.
app.get('/metrics', require('./lib/metrics').createMetricsHandler({ store, usage, version: APP_VERSION }));

// OpenAPI specification (dokumen mesin-baca untuk semua endpoint /api dan /v1).
app.get('/openapi.json', (req, res) => {
  res.type('application/json').send(JSON.stringify(openapi, null, 2));
});

/* ---------------- path & config helpers ---------------- */
function resolveTarget(target) {
  if (target === 'kilo') return { label: 'Kilo CLI', path: kiloConfigPath(), schema: SCHEMA_KILO };
  if (target === 'opencode') return { label: 'OpenCode', path: opencodeConfigPath(), schema: SCHEMA_OPENCODE };
  return null;
}

function readJsonFile(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, data: null };
  const text = fs.readFileSync(filePath, 'utf8');
  if (!text.trim()) return { exists: true, data: {} };
  try {
    return { exists: true, data: JSON.parse(text) };
  } catch (e) {
    throw new Error(path.basename(filePath) + ' tidak valid: ' + e.message);
  }
}

function backupJsonFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const latest = filePath + '.bak';
  try { fs.copyFileSync(filePath, latest); } catch (e) { /* lanjut ke backup bertimestamp */ }
  try {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\..+$/, '');
    let dest = filePath + '.bak-' + stamp;
    if (fs.existsSync(dest)) dest = filePath + '.bak-' + stamp + '-' + Date.now();
    fs.copyFileSync(filePath, dest);
    // Rotasi: simpan MAX_BACKUPS arsip bertimestamp terbaru saja.
    const dir = path.dirname(filePath);
    const prefix = path.basename(filePath) + '.bak-';
    const olds = fs.readdirSync(dir).filter(n => n.startsWith(prefix)).sort();
    while (olds.length > MAX_BACKUPS) {
      const name = olds.shift();
      try { fs.unlinkSync(path.join(dir, name)); } catch (e) { /* abaikan */ }
    }
  } catch (e) { /* backup bertimestamp gagal tidak membatalkan penulisan */ }
  return latest;
}

function writeJsonFile(filePath, data, opts) {
  const backup = !opts || opts.backup !== false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (backup) backupJsonFile(filePath);
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  const mode = fs.statSync(filePath, { throwIfNoEntry: false })?.mode;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: mode === undefined ? 0o600 : mode & 0o777 });
  fs.renameSync(tmp, filePath);
}

function readClientsConfigOrThrow(filePath, schema) {
  const r = readJsonFile(filePath);
  if (!r.exists) return { $schema: schema, provider: {} };
  if (!r.data || typeof r.data !== 'object' || Array.isArray(r.data)) {
    throw new Error(path.basename(filePath) + ' harus berisi objek JSON');
  }
  return r.data;
}

function ensureProviderMap(cfg) {
  if (!cfg.provider || typeof cfg.provider !== 'object' || Array.isArray(cfg.provider)) cfg.provider = {};
  return cfg.provider;
}

function isHttpUrl(v) {
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

function endpointUrl() {
  if (PUBLIC_URL) return /\/v1$/i.test(PUBLIC_URL) ? PUBLIC_URL : PUBLIC_URL + '/v1';
  return dashboardUrl() + '/v1';
}

function routerEntry(target) {
  const models = Object.create(null);
  for (const pool of Object.values(store.read().pools)) {
    // Entri nama pool = model default; model tambahan = "<pool>:<modelId>" (sama dengan /v1/models).
    for (const e of poolModelEntries(pool)) models[e.id] = { name: e.name };
  }
  return {
    npm: ROUTER_NPM,
    name: ROUTER_ENTRY_NAME,
    options: { baseURL: endpointUrl(), apiKey: settings.ensureToken(target) },
    models
  };
}

// ID + nama model per pool untuk config CLI: nama pool (model default) + "<pool>:<modelId>".
function poolModelEntries(pool) {
  const list = pool.models && pool.models.length ? pool.models : [{ id: pool.model || pool.name, model: pool.model || pool.name }];
  const out = [{ id: pool.name, name: pool.name }];
  for (const m of list.slice(1)) out.push({ id: pool.name + ':' + m.id, name: m.model || m.id });
  return out;
}

// Seluruh ID model pool — dipakai deteksi stale CLI agar config dibandingkan lengkap.
function allModelIds() {
  const out = [];
  for (const pool of Object.values(store.read().pools)) out.push(...poolModelEntries(pool).map(e => e.id));
  return out;
}

/* ---------------- response / error helpers ---------------- */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, status, message) => res.status(status).json({ error: message });

function parseKeyList(input) {
  if (!Array.isArray(input)) return { error: 'keys harus berupa array' };
  const out = [];
  const seen = new Set();
  for (const entry of input) {
    const k = normalizeKey(entry);
    if (!k) continue;
    if (seen.has(k.value)) return { error: 'API key duplikat: ' + k.value.slice(0, 8) + '…' };
    seen.add(k.value);
    out.push(k);
  }
  return { keys: out };
}

// Daftar model untuk pool multi-model: entri string polos atau { id?, model?, baseURL? }.
// id = segmen setelah "<pool>:" (default = model); baseURL = override opsional per model.
function parseModelList(input) {
  if (input === undefined) return { models: [] };
  if (!Array.isArray(input)) return { error: 'models harus berupa array' };
  const out = [];
  const seen = new Set();
  for (const entry of input) {
    const m = normalizeModel(entry);
    if (!m) continue;
    if (seen.has(m.id)) return { error: 'Model id duplikat dalam satu pool: ' + m.id };
    if (m.baseURL && !isHttpUrl(normalizeEndpoint(m.baseURL))) return { error: 'Base URL model "' + m.id + '" harus diawali http:// atau https://' };
    seen.add(m.id);
    out.push(m);
  }
  if (out.length > 50) return { error: 'Terlalu banyak model dalam satu pool (maks 50)' };
  return { models: out };
}

function mergeKeys(prevKeys, incoming) {
  const parsed = parseKeyList(incoming);
  if (parsed.error) return parsed;
  const prev = new Map(prevKeys.map(k => [k.value, k]));
  // Pertahankan status key lama (used/cooldown/error) tapi adopsi definisi key baru
  // (value/model/baseURL/source) supaya edit member pool "mix" tidak hilang.
  return {
    keys: parsed.keys.map(k => {
      const old = prev.get(k.value);
      if (!old) return k;
      return { ...k, used: old.used, cooldownUntil: old.cooldownUntil, lastError: old.lastError, lastErrorCode: old.lastErrorCode, lastUsedAt: old.lastUsedAt, lastTestedAt: old.lastTestedAt, addedAt: old.addedAt };
    })
  };
}

function maskApiKey(value) {
  const s = String(value || '');
  if (!s) return '';
  if (s.length <= 8) return '•'.repeat(Math.max(4, s.length));
  return s.slice(0, 4) + '…' + s.slice(-4);
}

// Tolak request lintas-origin ke management API (CSRF/DNS-rebinding guard untuk browser).
// Request non-browser (curl/script) tanpa header Origin tetap diizinkan.
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch (e) { host = ''; }
    if (!host || host !== req.headers.host) return bad(res, 403, 'origin tidak diizinkan');
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') return bad(res, 403, 'origin tidak diizinkan');
  next();
});

// Provider terdaftar dicocokkan menggunakan endpoint efektif dan key bila endpoint dibagi.
let providerConfigCache;
function registeredProviders() {
  const file = opencodeConfigPath();
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return [];
  const stamp = stat.ino + ':' + stat.mtimeMs + ':' + stat.size;
  if (providerConfigCache?.file !== file || providerConfigCache.stamp !== stamp) {
    const { data } = readJsonFile(file);
    const entries = Object.entries(data?.provider || {}).filter(([id, provider]) => id !== ROUTER_PROVIDER_ID && provider);
    providerConfigCache = { file, stamp, entries };
  }
  return providerConfigCache.entries;
}

function upstreamProviderId(baseURL, apiKey) {
  const candidates = registeredProviders().filter(([, provider]) => normalizeEndpoint(provider.options?.baseURL) === normalizeEndpoint(baseURL));
  const matches = candidates.filter(([, provider]) => provider.options?.apiKey === apiKey);
  if (matches.length === 1) return matches[0][0];
  return candidates.length === 1 ? candidates[0][0] : null;
}

/* ---------------- providers (opencode.json editor) ---------------- */
app.get('/api/providers', wrap((req, res) => {
  const p = opencodeConfigPath();
  const r = readJsonFile(p);
  if (!r.exists) return res.json({ providers: [], path: p, exists: false });
  const cfg = r.data && typeof r.data === 'object' ? r.data : {};
  // API key mentah tidak pernah dikirim di daftar; hanya versi masked + flag.
  const providers = Object.entries(cfg.provider || {}).map(([id, prov]) => {
    const key = (prov.options && prov.options.apiKey) || '';
    return {
      id,
      name: prov.name || id,
      baseURL: (prov.options && prov.options.baseURL) || '',
      hasApiKey: !!key,
      apiKeyMasked: maskApiKey(key),
      models: Object.keys(prov.models || {})
    };
  });
  res.json({ providers, path: p, exists: true });
}));

// Reveal key mentah hanya saat diminta eksplisit oleh tombol "Lihat".
app.get('/api/providers/:id/key', wrap((req, res) => {
  const { id } = req.params;
  const p = opencodeConfigPath();
  const r = readJsonFile(p);
  if (!r.exists) return bad(res, 404, 'provider tidak ditemukan');
  const cfg = r.data && typeof r.data === 'object' ? r.data : {};
  const prov = cfg.provider && cfg.provider[id];
  if (!prov) return bad(res, 404, 'provider tidak ditemukan');
  res.json({ id, apiKey: (prov.options && prov.options.apiKey) || '' });
}));

app.post('/api/providers', wrap((req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();
  const baseURL = normalizeEndpoint(body.baseURL || '');
  const apiKey = String(body.apiKey || '').trim();
  const model = String(body.model || '').trim() || 'qwen/qwen4-35b-a3b-uncensored';
  if (!name) return bad(res, 400, 'Nama provider wajib diisi');
  if (!isHttpUrl(baseURL)) return bad(res, 400, 'Base URL harus diawali http:// atau https://');
  if (!apiKey) return bad(res, 400, 'API key wajib diisi');
  const p = opencodeConfigPath();
  const cfg = readClientsConfigOrThrow(p, SCHEMA_OPENCODE);
  const providers = ensureProviderMap(cfg);
  const provTaken = new Set(Object.values(providers).map(x => String((x && x.name) || '').trim().toLowerCase()));
  if (provTaken.has(name.toLowerCase())) return bad(res, 409, 'Nama provider "' + name + '" sudah dipakai');
  let n = 1;
  while (providers['inferway-' + n]) n++;
  const id = 'inferway-' + n;
  providers[id] = {
    npm: '@ai-sdk/openai-compatible',
    name,
    options: { baseURL, apiKey },
    models: { [model]: { name: model } }
  };
  writeJsonFile(p, cfg);
  res.json({ ok: true, id });
}));

app.put('/api/providers/:id', wrap((req, res) => {
  const { id } = req.params;
  const body = req.body || {};
  const p = opencodeConfigPath();
  const r = readJsonFile(p);
  if (!r.exists) return bad(res, 404, 'provider tidak ditemukan');
  const cfg = r.data && typeof r.data === 'object' ? r.data : {};
  const providers = ensureProviderMap(cfg);
  const prov = providers[id];
  if (!prov) return bad(res, 404, 'provider tidak ditemukan');
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) return bad(res, 400, 'Nama provider wajib diisi');
    prov.name = name;
  }
  if (!prov.options || typeof prov.options !== 'object') prov.options = {};
  if (body.baseURL !== undefined) {
    const url = normalizeEndpoint(body.baseURL);
    if (!isHttpUrl(url)) return bad(res, 400, 'Base URL harus diawali http:// atau https://');
    prov.options.baseURL = url;
  }
  // apiKey kosong/tidak dikirim = pertahankan key lama (form edit tidak pernah membawa raw key).
  if (body.apiKey !== undefined) {
    const apiKey = String(body.apiKey).trim();
    if (apiKey) prov.options.apiKey = apiKey;
    else if (!prov.options.apiKey) return bad(res, 400, 'API key wajib diisi');
  }
  writeJsonFile(p, cfg);
  res.json({ ok: true });
}));

app.delete('/api/providers/:id', wrap((req, res) => {
  const { id } = req.params;
  const p = opencodeConfigPath();
  const r = readJsonFile(p);
  if (!r.exists) return bad(res, 404, 'provider tidak ditemukan');
  const cfg = r.data && typeof r.data === 'object' ? r.data : {};
  const providers = ensureProviderMap(cfg);
  if (!providers[id]) return bad(res, 404, 'provider tidak ditemukan');
  delete providers[id];
  writeJsonFile(p, cfg);
  res.json({ ok: true });
}));

/* ---------------- pools & keys ---------------- */
app.get('/api/pools', wrap((req, res) => {
  res.json(store.read());
}));

app.post('/api/pools', wrap((req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();
  const baseURL = normalizeEndpoint(body.baseURL || '');
  const model = String(body.model || '').trim() || name;
  const type = ['mix', 'split'].includes(body.type) ? body.type : 'single';
  const source = String(body.source || '').trim();
  if (!name) return bad(res, 400, 'Nama pool wajib diisi');
  if (name.length > 120) return bad(res, 400, 'Nama pool terlalu panjang (maks 120)');
  if (baseURL && !isHttpUrl(baseURL)) return bad(res, 400, 'Base URL harus diawali http:// atau https://');
  const existing = store.read();
  if (existing.pools[name]) return bad(res, 409, 'Pool dengan nama "' + name + '" sudah ada');
  const parsed = parseKeyList(body.keys === undefined ? [] : body.keys);
  if (parsed.error) return bad(res, 400, parsed.error);
  const parsedModels = parseModelList(body.models);
  if (parsedModels.error) return bad(res, 400, parsedModels.error);
  // Budget (opsional): limit harus angka > 0; input budget invalid → 400.
  let budget = null;
  if (body.budget !== undefined && body.budget !== null) {
    budget = normalizeBudget(body.budget);
    if (!budget) return bad(res, 400, 'budget tidak valid: limit harus angka > 0');
  }
  // Pool multi-model: models[] dipakai apa adanya; tanpa models → satu model dari field `model`/nama.
  const models = parsedModels.models.length ? parsedModels.models : [{ id: model, model, baseURL: '' }];
  const anyBase = parsed.keys.some(k => k.baseURL && /^https?:\/\//i.test(k.baseURL))
    || models.some(m => m.baseURL && /^https?:\/\//i.test(m.baseURL));
  if (!baseURL && !anyBase) return bad(res, 400, 'Base URL pool wajib diisi (atau isi baseURL per key/model untuk pool mix)');
  store.mutate(d => {
    d.pools[name] = { name, type, source, baseURL, model: models[0].model, models, split: normalizeSplit(body.split), budget, keys: parsed.keys };
  });
  syncConnectedClients();
  res.json({ ok: true, pool: store.read().pools[name] });
}));

app.put('/api/pools/:name', wrap((req, res) => {
  const { name } = req.params;
  const body = req.body || {};
  const current = store.read().pools[name];
  if (!current) return bad(res, 404, 'pool tidak ditemukan');
  if (body.baseURL !== undefined) {
    const url = normalizeEndpoint(body.baseURL);
    if (url && !isHttpUrl(url)) return bad(res, 400, 'Base URL harus diawali http:// atau https://');
    current.baseURL = url;
  }
  if (body.models !== undefined) {
    const parsed = parseModelList(body.models);
    if (parsed.error) return bad(res, 400, parsed.error);
    if (!parsed.models.length) return bad(res, 400, 'Pool harus punya minimal satu model');
    current.models = parsed.models;
    current.model = parsed.models[0].model; // invariant: model = cermin models[0].model
  }
  if (body.model !== undefined) {
    const model = String(body.model).trim();
    if (!model) return bad(res, 400, 'Model upstream tidak boleh kosong');
    current.model = model;
    // Jaga invariant model === models[0].model saat default model diubah sendiri.
    const models = current.models && current.models.length ? current.models.slice() : [{ id: model, model, baseURL: '' }];
    models[0] = { ...models[0], model };
    current.models = models;
  }
  if (body.type !== undefined) current.type = ['mix', 'split'].includes(body.type) ? body.type : 'single';
  if (body.source !== undefined) current.source = String(body.source).trim();
  if (body.split !== undefined) current.split = normalizeSplit(body.split);
  if (body.budget !== undefined) {
    if (body.budget === null) current.budget = null;
    else {
      const b = normalizeBudget(body.budget);
      if (!b) return bad(res, 400, 'budget tidak valid: limit harus angka > 0');
      current.budget = b;
    }
  }
  if (body.keys !== undefined) {
    const merged = mergeKeys(current.keys, body.keys);
    if (merged.error) return bad(res, 400, merged.error);
    current.keys = merged.keys;
  }
  // Pool tetap harus punya baseURL efektif: pool, per-key, atau per-model.
  if (!isHttpUrl(current.baseURL) && !anyMemberBase(current)) {
    return bad(res, 400, 'Base URL pool wajib diisi (atau isi baseURL per key/model untuk pool mix)');
  }
  store.mutate(d => { d.pools[name] = current; });
  syncConnectedClients();
  res.json({ ok: true, pool: store.read().pools[name] });
}));

app.delete('/api/pools/:name', wrap((req, res) => {
  const { name } = req.params;
  const exists = !!store.read().pools[name];
  if (!exists) return bad(res, 404, 'pool tidak ditemukan');
  store.mutate(d => { delete d.pools[name]; });
  syncConnectedClients();
  res.json({ ok: true });
}));

// Tambah model ke pool yang sudah jalan tanpa restart — keys & status key tidak tersentuh.
// Body: satu objek { id?, model, baseURL? } atau beberapa di bawah "models".
app.post('/api/pools/:name/models', wrap((req, res) => {
  const { name } = req.params;
  const body = req.body || {};
  const current = store.read().pools[name];
  if (!current) return bad(res, 404, 'pool tidak ditemukan');
  const parsed = parseModelList(body.models !== undefined ? body.models : [body]);
  if (parsed.error) return bad(res, 400, parsed.error);
  if (!parsed.models.length) return bad(res, 400, 'Model wajib diisi (field "model" atau "id")');
  const existing = current.models && current.models.length ? current.models : poolModels(current);
  const added = [];
  for (const m of parsed.models) {
    if (existing.some(x => x.id === m.id)) return bad(res, 409, 'Model id sudah ada di pool ini: ' + m.id);
    existing.push(m);
    added.push(m);
  }
  store.mutate(d => { d.pools[name].models = existing; d.pools[name].model = existing[0].model; });
  syncConnectedClients();
  res.json({ ok: true, added, pool: store.read().pools[name] });
}));

// Hapus satu model dari pool. Model terakhir tidak boleh dihapus (pool harus punya minimal satu model).
app.delete('/api/pools/:name/models/:id', wrap((req, res) => {
  const { name } = req.params;
  const id = String(req.params.id || '').trim();
  const current = store.read().pools[name];
  if (!current) return bad(res, 404, 'pool tidak ditemukan');
  const models = current.models && current.models.length ? current.models : poolModels(current);
  const idx = models.findIndex(m => m.id === id);
  if (idx === -1) return bad(res, 404, 'model tidak ditemukan di pool ini: ' + id);
  if (models.length <= 1) return bad(res, 400, 'Pool harus punya minimal satu model — hapus pool bila semua model ingin dibuang');
  const next = models.filter((_, i) => i !== idx);
  store.mutate(d => { d.pools[name].models = next; d.pools[name].model = next[0].model; });
  syncConnectedClients();
  res.json({ ok: true, removed: id, pool: store.read().pools[name] });
}));

app.put('/api/pools/:name/keys', wrap((req, res) => {
  const { name } = req.params;
  const body = req.body || {};
  if (!Array.isArray(body.keys)) return bad(res, 400, 'keys harus berupa array');
  const current = store.read().pools[name];
  if (!current) return bad(res, 404, 'pool tidak ditemukan');
  const merged = mergeKeys(current.keys, body.keys);
  if (merged.error) return bad(res, 400, merged.error);
  store.mutate(d => { d.pools[name].keys = merged.keys; });
  res.json({ ok: true, pool: store.read().pools[name] });
}));

app.post('/api/pools/:name/keys', wrap((req, res) => {
  const { name } = req.params;
  const body = req.body || {};
  const raw = body.key !== undefined ? body.key : body.value;
  const k = normalizeKey(raw);
  if (!k) return bad(res, 400, 'API key wajib diisi');
  const current = store.read().pools[name];
  if (!current) return bad(res, 404, 'pool tidak ditemukan');
  if (current.keys.some(x => x.value === k.value)) return bad(res, 409, 'API key sudah ada di pool ini');
  store.mutate(d => { d.pools[name].keys.push(k); });
  res.json({ ok: true, index: current.keys.length, pool: store.read().pools[name] });
}));

function keyIndexParam(req, res, keys) {
  const idx = Number(req.params.index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= keys.length) {
    bad(res, 404, 'key tidak ditemukan');
    return null;
  }
  return idx;
}

app.delete('/api/pools/:name/keys/:index', wrap((req, res) => {
  const { name } = req.params;
  const current = store.read().pools[name];
  if (!current) return bad(res, 404, 'pool tidak ditemukan');
  const idx = keyIndexParam(req, res, current.keys);
  if (idx === null) return;
  store.mutate(d => { d.pools[name].keys.splice(idx, 1); });
  res.json({ ok: true, pool: store.read().pools[name] });
}));

app.post('/api/pools/:name/keys/:index/reset', wrap((req, res) => {
  const { name } = req.params;
  const current = store.read().pools[name];
  if (!current) return bad(res, 404, 'pool tidak ditemukan');
  const idx = keyIndexParam(req, res, current.keys);
  if (idx === null) return;
  store.mutate(d => {
    const k = d.pools[name].keys[idx];
    k.used = 0;
    k.cooldownUntil = 0;
    k.lastError = '';
    k.lastErrorCode = '';
  });
  res.json({ ok: true, pool: store.read().pools[name] });
}));

/* ---------------- export / import pools ---------------- */
app.get('/api/export', wrap((req, res) => {
  const data = store.read();
  res.json({ app: 'kykloo', version: 1, exportedAt: new Date().toISOString(), pools: data.pools });
}));

app.post('/api/import', wrap((req, res) => {
  const body = req.body || {};
  let src = null;
  if (body.pools && typeof body.pools === 'object' && !Array.isArray(body.pools)) src = body.pools;
  else if (Array.isArray(body)) src = Object.fromEntries(body.filter(p => p && typeof p === 'object').map((p, i) => [String(p.name || '').trim() || 'pool-' + (i + 1), p]));
  else if (body.name && typeof body === 'object') src = { [String(body.name).trim()]: body };
  if (!src) return bad(res, 400, 'Format import tidak dikenal — kirim { "pools": { "nama": { ... } } }, array pool, atau satu objek pool');
  const current = store.read().pools;
  const added = [], updated = [], invalid = [];
  for (const [rawName, raw] of Object.entries(src)) {
    const name = String(rawName || '').trim();
    const fail = (reason) => invalid.push({ name: name || '(tanpa nama)', reason });
    if (!name) { fail('Nama pool wajib diisi'); continue; }
    if (name.length > 120) { fail('Nama pool terlalu panjang (maks 120)'); continue; }
    const r = raw && typeof raw === 'object' ? raw : {};
    const baseURL = normalizeEndpoint(r.baseURL || '');
    if (r.baseURL && !isHttpUrl(baseURL)) { fail('Base URL harus diawali http:// atau https://'); continue; }
    const rawKeys = Array.isArray(r.keys) ? r.keys : (typeof r.keys === 'string' ? r.keys.split('\n') : []);
    const parsed = parseKeyList(rawKeys);
    if (parsed.error) { fail(parsed.error); continue; }
    const rawModelsForBase = Array.isArray(r.models) ? r.models : [];
    const anyRawModelBase = rawModelsForBase.some(m => {
      const u = normalizeEndpoint((m && typeof m === 'object' ? m.baseURL : '') || '');
      return isHttpUrl(u);
    });
    if (!baseURL && !parsed.keys.some(k => k.baseURL && /^https?:\/\//i.test(k.baseURL)) && !anyRawModelBase) {
      fail('Base URL pool wajib diisi (atau isi baseURL per key/model untuk pool mix)');
      continue;
    }
    const model = String(r.model || '').trim() || name;
    const pool = normalizePool(name, { ...r, name, baseURL, model, keys: parsed.keys });
    const isUpdate = !!current[name];
    store.mutate(d => { d.pools[name] = pool; });
    (isUpdate ? updated : added).push(name);
  }
  syncConnectedClients();
  res.json({ ok: true, added, updated, invalid, total: added.length + updated.length });
}));

/* ---------------- quick connect presets ---------------- */
const QUICK_CONNECT_PRESETS = [
  { id: 'openai', label: 'OpenAI', baseURL: 'https://api.openai.com/v1', models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo'], icon: '🤖' },
  { id: 'anthropic', label: 'Anthropic', baseURL: 'https://api.anthropic.com/v1', models: ['claude-sonnet-4-5-20250929', 'claude-opus-4-5-20251101', 'claude-haiku-4-5-20251001'], icon: '🧠' },
  { id: 'deepseek', label: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-coder', 'deepseek-reasoner'], icon: '🔮' },
  { id: 'gemini', label: 'Google Gemini', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'], icon: '💎' },
  { id: 'openrouter', label: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', models: ['openai/gpt-4o', 'anthropic/claude-3.5-sonnet', 'google/gemini-pro'], icon: '🔀' },
  { id: 'groq', label: 'Groq', baseURL: 'https://api.groq.com/openai/v1', models: ['llama-3.3-70b-versatile', 'mixtral-8x7b-32768', 'gemma2-9b-it'], icon: '⚡' },
  { id: 'ollama', label: 'Ollama (local)', baseURL: 'http://localhost:11434/v1', models: ['llama3.2', 'mistral', 'phi3'], icon: '🦙' },
  { id: 'inferway', label: 'Inferway', baseURL: 'https://api.inferway.ai/v1', models: ['qwen/qwen4-35b-a3b-uncensored', 'qwen/qwen3-coder'], icon: '🚀' },
  { id: 'freebuff', label: 'FreeBuff', baseURL: 'https://freebuff.llm.pm/v1', models: ['deepseek-v4.1-flash', 'solar-pro', 'solar-mini'], icon: '🎁' }
];

app.get('/api/quick-connect', wrap((req, res) => {
  res.json({ presets: QUICK_CONNECT_PRESETS });
}));

app.post('/api/quick-connect', wrap((req, res) => {
  const body = req.body || {};
  const presetId = String(body.presetId || '').trim();
  const apiKey = String(body.apiKey || '').trim();
  // F7 fix: Validate model type - reject objects/arrays, accept strings only
  let modelName = '';
  if(body.model !== undefined && body.model !== null){
    if(typeof body.model !== 'string'){
      return bad(res, 400, 'model harus berupa string');
    }
    modelName = body.model.trim();
  }
  const poolName = String(body.poolName || '').trim();
  
  if (!presetId) return bad(res, 400, 'presetId wajib diisi');
  if (!apiKey) return bad(res, 400, 'API key wajib diisi');
  
  const preset = QUICK_CONNECT_PRESETS.find(p => p.id === presetId);
  if (!preset) return bad(res, 404, 'preset tidak dikenal: ' + presetId);
  
  const finalPoolName = poolName || (presetId + ':' + (modelName || preset.models[0]));
  const finalModel = modelName || preset.models[0];
  if (finalPoolName.length > 120) return bad(res, 400, 'Nama pool terlalu panjang (maks 120)');
  
  // Check if pool already exists
  const existing = store.read();
  if (existing.pools[finalPoolName]) {
    return bad(res, 409, 'Pool dengan nama "' + finalPoolName + '" sudah ada');
  }
  
  const newPool = {
    name: finalPoolName,
    type: 'single',
    source: presetId,
    baseURL: preset.baseURL,
    model: finalModel,
    split: normalizeSplit({}),
    keys: [normalizeKey({ value: apiKey, model: finalModel, baseURL: preset.baseURL, source: presetId })]
  };
  
  store.mutate(d => { d.pools[finalPoolName] = newPool; });
  syncConnectedClients();
  
  res.json({ 
    ok: true, 
    pool: store.read().pools[finalPoolName],
    preset: { id: preset.id, label: preset.label, icon: preset.icon }
  });
}));

/* ---------------- upstream test & model discovery ---------------- */
// Deteksi error yang dikirim di BODY walau HTTP status 2xx.
// Banyak provider membalas 200 dengan { error: {...} }, { success:false, code },
// atau { status:"suspended" } — key seperti ini HARUS dianggap gagal, bukan OK.
function detectBodyError(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const err = data.error;
  if (err) {
    if (typeof err === 'string') return { code: 'error', message: err };
    if (typeof err === 'object') {
      const code = String(err.code || err.type || err.error_code || err.errorCode || 'error');
      const message = String(err.message || err.msg || err.detail || code);
      return { code, message };
    }
    return { code: 'error', message: 'error dari upstream' };
  }
  const code = String(data.error_code || data.errorCode || data.code || '');
  const status = String(data.status || '');
  const message = String(data.message || data.msg || data.detail || '');
  const suspended = /suspend|banned|disabled|deactivat|revoked/i.test([status, code, message].join(' '));
  if (data.error_code || data.errorCode || data.suspended === true || data.success === false || suspended) {
    const fallback = data.suspended === true || suspended ? 'suspended' : 'upstream_error';
    return { code: code || status || fallback, message: message || code || status || fallback };
  }
  return null;
}

async function fetchUpstreamModels(baseURL, apiKey) {
  const url = normalizeEndpoint(baseURL) + '/models';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
  try {
    const headers = { Accept: 'application/json' };
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
    const upstream = await fetch(url, { headers, signal: controller.signal });
    const text = await upstream.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    const bodyErr = detectBodyError(data);
    if (!upstream.ok) {
      return {
        ok: false,
        status: upstream.status,
        code: bodyErr ? bodyErr.code : null,
        error: bodyErr ? bodyErr.message : (text.slice(0, 300) || ('HTTP ' + upstream.status)),
        retryAfter: upstream.headers.get('retry-after')
      };
    }
    // HTTP 200 tapi body berisi error/suspended → tetap gagal.
    if (bodyErr) {
      return { ok: false, status: upstream.status, code: bodyErr.code, error: bodyErr.message };
    }
    if (!data) {
      return { ok: false, status: upstream.status, code: 'invalid_response', error: 'respons /models bukan JSON' };
    }
    return { ok: true, status: upstream.status, code: null, models: extractModelIds(data) };
  } catch (e) {
    return { ok: false, status: 0, code: e && e.name === 'AbortError' ? 'timeout' : 'network_error', error: e && e.name === 'AbortError' ? `timeout setelah ${TEST_TIMEOUT_MS}ms` : ((e && e.message) || 'network error') };
  } finally {
    clearTimeout(timer);
  }
}

function extractModelIds(data) {
  const list = Array.isArray(data) ? data
    : Array.isArray(data && data.data) ? data.data
    : Array.isArray(data && data.models) ? data.models : [];
  const ids = [];
  for (const item of list) {
    const id = typeof item === 'string' ? item : (item && (item.id || item.name || item.model));
    const s = typeof id === 'string' ? id.trim() : '';
    if (s && !ids.includes(s)) ids.push(s);
  }
  return ids.sort((a, b) => a.localeCompare(b));
}

// Base URL efektif satu member pool: override per-key → baseURL model yang cocok
// → baseURL pool. Pool "mix" boleh mencampur provider dengan baseURL berbeda.
function effectiveMemberBase(pool, key) {
  const valid = (v) => { const u = normalizeEndpoint(v || ''); return isHttpUrl(u) ? u : ''; };
  const direct = valid(key && key.baseURL);
  if (direct) return direct;
  const modelId = String((key && key.model) || '').trim();
  if (modelId) {
    const models = Array.isArray(pool && pool.models) ? pool.models : [];
    const m = models.find(x => x && (x.id === modelId || x.model === modelId));
    const modelBase = valid(m && m.baseURL);
    if (modelBase) return modelBase;
  }
  return valid(pool && pool.baseURL);
}

function anyMemberBase(pool) {
  const keys = Array.isArray(pool && pool.keys) ? pool.keys : [];
  if (keys.some(k => isHttpUrl(normalizeEndpoint(k && k.baseURL || '')))) return true;
  const models = Array.isArray(pool && pool.models) ? pool.models : [];
  if (models.some(m => isHttpUrl(normalizeEndpoint(m && m.baseURL || '')))) return true;
  return false;
}

app.post('/api/fetch-models', wrap(async (req, res) => {
  const body = req.body || {};
  const baseURL = normalizeEndpoint(body.baseURL || '');
  if (!isHttpUrl(baseURL)) return bad(res, 400, 'Base URL harus diawali http:// atau https://');
  // Coba semua key yang diberikan berurutan; key yang kena limit/401 tidak menggagalkan pencarian model.
  const rawKeys = Array.isArray(body.keys) ? body.keys : [body.apiKey];
  const candidates = [];
  for (const raw of rawKeys) {
    const s = String(raw || '').trim();
    if (s && !candidates.includes(s)) candidates.push(s);
    if (candidates.length >= 10) break;
  }
  if (!candidates.length) candidates.push('');
  let last = null;
  for (const apiKey of candidates) {
    const result = await fetchUpstreamModels(baseURL, apiKey);
    if (result.ok) {
      return res.json({ ok: true, models: result.models, count: result.models.length });
    }
    last = result;
    // 401/403/429 berarti key bermasalah — lanjut ke key berikutnya. Error lain (URL/jaringan) langsung dilaporkan.
    if (![401, 403, 429].includes(result.status)) break;
  }
  return bad(res, 502, `Gagal mengambil daftar model (HTTP ${(last && last.status) || 'jaringan'}): ${(last && last.error) || 'unknown error'}`);
}));

app.post('/api/pools/:name/test', wrap(async (req, res) => {
  const { name } = req.params;
  const body = req.body || {};
  const pool = store.read().pools[name];
  if (!pool) return bad(res, 404, 'pool tidak ditemukan');
  if (!pool.keys.length) return bad(res, 400, 'pool belum punya API key');
  if (!isHttpUrl(pool.baseURL) && !anyMemberBase(pool)) {
    return bad(res, 400, 'Base URL pool belum valid (isi pool/member baseURL)');
  }

  let indices;
  if (body.index !== undefined && body.index !== null) {
    const idx = Number(body.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= pool.keys.length) return bad(res, 404, 'key tidak ditemukan');
    indices = [idx];
  } else {
    indices = pool.keys.map((_, i) => i);
  }

  const results = await Promise.all(indices.map(async (idx) => {
    const member = pool.keys[idx];
    const value = member.value;
    const base = effectiveMemberBase(pool, member);
    if (!base) {
      const errorText = 'baseURL member tidak valid untuk key #' + idx;
      store.mutate(d => {
        const k = d.pools[name] && d.pools[name].keys[idx];
        if (!k || k.value !== value) return;
        k.lastTestedAt = Date.now();
        k.lastError = errorText;
        k.lastErrorCode = 'invalid_base_url';
      });
      return { index: idx, ok: false, status: 0, code: 'invalid_base_url', ms: 0, error: errorText, baseURL: '' };
    }
    const started = Date.now();
    const r = await fetchUpstreamModels(base, value);
    const ms = Date.now() - started;
    const testedAt = Date.now();
    const errorText = r.ok ? '' : r.error;
    const errorCode = r.ok ? '' : (r.code || '');
    store.mutate(d => {
      const k = d.pools[name] && d.pools[name].keys[idx];
      if (!k || k.value !== value) return;
      k.lastTestedAt = testedAt;
      k.lastError = String(errorText || '').slice(0, 500);
      k.lastErrorCode = String(errorCode || '').slice(0, 120);
      if (r.ok) k.cooldownUntil = 0;
    });
    return {
      index: idx,
      ok: r.ok,
      status: r.status,
      code: errorCode || null,
      ms,
      baseURL: base,
      error: errorText || null,
      models: r.ok ? r.models : undefined
    };
  }));

  res.json({ ok: results.some(r => r.ok), results, pool: store.read().pools[name] });
}));

/* ---------------- auto key-health (test key terjadwal) ---------------- */
// Auto-test semua key pool berkala (GET <baseURL>/models lewat fetchUpstreamModels):
// perbarui lastTestedAt/lastError; key sukses di-cooldown-clear. Round berjalan
// sekuensial (hindari membanjiri upstream); round sebelumnya yang masih jalan
// dilewati. Timer unref — tidak menahan proses saat shutdown.
const keyHealthState = { lastRunAt: 0, lastRoundMs: 0, tested: 0, failed: 0, running: false };

async function runKeyHealthRound() {
  if (keyHealthState.running) return;
  keyHealthState.running = true;
  const startedAt = Date.now();
  let tested = 0;
  let failed = 0;
  try {
    const pools = store.read().pools;
    for (const [name, pool] of Object.entries(pools)) {
      if (!pool || !pool.keys || !pool.keys.length) continue;
      for (let idx = 0; idx < pool.keys.length; idx++) {
        const member = pool.keys[idx];
        const value = member.value;
        // Base efektif per member: pool "mix" boleh beda provider/baseURL tiap key.
        const base = effectiveMemberBase(pool, member);
        if (!base) continue;
        const r = await fetchUpstreamModels(base, value);
        tested++;
        if (!r.ok) failed++;
        const testedAt = Date.now();
        store.mutate(d => {
          const k = d.pools[name] && d.pools[name].keys[idx];
          if (!k || k.value !== value) return; // pool/key berubah saat round jalan — skip
          k.lastTestedAt = testedAt;
          k.lastError = r.ok ? '' : String(r.error || '').slice(0, 500);
          k.lastErrorCode = r.ok ? '' : String(r.code || '').slice(0, 120);
          if (r.ok) k.cooldownUntil = 0;
        });
      }
    }
  } finally {
    keyHealthState.running = false;
    keyHealthState.lastRunAt = Date.now();
    keyHealthState.lastRoundMs = Date.now() - startedAt;
    keyHealthState.tested = tested;
    keyHealthState.failed = failed;
  }
}

if (config.keyHealthEnabled) {
  const interval = config.keyHealthIntervalMs;
  const timer = setInterval(() => { runKeyHealthRound().catch(() => { /* health check gagal tidak boleh mematikan server */ }); }, interval);
  if (timer.unref) timer.unref();
  // Round pertama tak lama setelah start (jangan tunggu interval penuh).
  const initial = setTimeout(() => { runKeyHealthRound().catch(() => {}); }, Math.min(3000, interval));
  if (initial.unref) initial.unref();
}

/* ---------------- model sources (agent CLI -> pools) ---------------- */
// Daftar CLI/agent yang bisa jadi sumber model (modelSource) beserta saran model defaultnya.
app.get('/api/sources', wrap((req, res) => {
  const sources = CLIENTS.filter(c => c.modelSource).map(c => ({
    id: c.id,
    label: c.label,
    kind: c.kind,
    defaultBaseURL: c.defaultBaseURL || '',
    defaultModels: Array.isArray(c.defaultModels) ? c.defaultModels : []
  }));
  res.json({ sources });
}));

// Provision: buat pool otomatis dari model default sebuah sumber (nama pool = "<sumber>:<model>").
// Tiap pool dapat `source` agar model ter-group per App di picker CLI.
app.post('/api/sources/:id/provision', wrap((req, res) => {
  const { id } = req.params;
  const def = CLIENTS.find(c => c.id === id);
  if (!def) return bad(res, 404, 'sumber tidak dikenal: ' + id);
  if (!def.modelSource) return bad(res, 400, 'sumber "' + id + '" bukan model source');
  const body = req.body || {};
  const models = (Array.isArray(body.models) && body.models.length ? body.models : (def.defaultModels || []))
    .map(m => String(m || '').trim()).filter(Boolean);
  if (!models.length) return bad(res, 400, 'tidak ada model untuk diprovision');
  const baseURL = normalizeEndpoint(String(body.baseURL || def.defaultBaseURL || ''));
  if (baseURL && !isHttpUrl(baseURL)) return bad(res, 400, 'Base URL harus diawali http:// atau https://');
  const created = [];
  store.mutate(d => {
    for (const m of models) {
      const name = id + ':' + m;
      if (d.pools[name]) { created.push({ name, source: id, created: false }); continue; }
      const apiKey = String(body.apiKey || '').trim() || ('sk-' + id + '-' + m.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
      d.pools[name] = {
        name,
        type: 'single',
        source: id,
        baseURL: baseURL || '',
        model: m,
        keys: [normalizeKey({ value: apiKey, model: '', baseURL: '', source: id })]
      };
      created.push({ name, source: id, created: true });
    }
  });
  syncConnectedClients();
  res.json({ ok: true, source: id, baseURL: baseURL || '', created });
}));

/* ---------------- model sources utk form pool ---------------- */
// Daftar terpadu utk opsi "Ambil model dari" di form pool: provider dengan API key
// tersimpan (opencode config) + registry CLI dengan status installed.
app.get('/api/model-sources', wrap(async (req, res) => {
  const p = opencodeConfigPath();
  const r = readJsonFile(p);
  const cfg = r.exists && r.data && typeof r.data === 'object' ? r.data : {};
  const providers = Object.entries(cfg.provider || {}).map(([id, prov]) => {
    const key = (prov.options && prov.options.apiKey) || '';
    return {
      id,
      name: prov.name || id,
      baseURL: (prov.options && prov.options.baseURL) || '',
      hasApiKey: !!key,
      apiKeyMasked: maskApiKey(key),
      models: Object.keys(prov.models || {})
    };
  });
  let installedIds = [];
  try {
    const d = await getClients(false);
    installedIds = (d.clients || []).filter(c => c.installed).map(c => c.id);
  } catch (e) { /* deteksi CLI gagal tidak boleh memblokir daftar */ }
  const clis = CLIENTS.map(c => ({
    id: c.id,
    label: c.label,
    kind: c.kind,
    defaultBaseURL: c.defaultBaseURL || '',
    defaultModels: Array.isArray(c.defaultModels) ? c.defaultModels : [],
    installed: installedIds.includes(c.id)
  }));
  res.json({ providers, clis, configPath: p });
}));

// Daftar model utk form pool: provider -> /models live dengan key tersimpan (fallback:
// model yang ter.deklarasi di config); CLI -> default model registry (tanpa network).
app.post('/api/model-sources/models', wrap(async (req, res) => {
  const body = req.body || {};
  const kind = String(body.kind || '').trim();
  const id = String(body.id || '').trim();
  if (!kind || !id) return bad(res, 400, 'kind dan id wajib diisi');
  if (kind === 'provider') {
    const p = opencodeConfigPath();
    const r = readJsonFile(p);
    const cfg = r.exists && r.data && typeof r.data === 'object' ? r.data : {};
    const providers = cfg.provider || {};
    const prov = Object.hasOwn(providers, id) ? providers[id] : null;
    if (!prov) return bad(res, 404, 'provider tidak ditemukan: ' + id);
    const baseURL = normalizeEndpoint((prov.options && prov.options.baseURL) || '');
    const apiKey = (prov.options && prov.options.apiKey) || '';
    const declared = Object.keys(prov.models || {});
    if (baseURL && isHttpUrl(baseURL)) {
      const up = await fetchUpstreamModels(baseURL, apiKey);
      const safeModels = up.ok ? up.models.filter(model => !apiKey || !model.includes(apiKey)) : [];
      const safeError = String(up.error || 'HTTP ' + up.status);
      const detail = apiKey ? safeError.split(apiKey).join('[disembunyikan]') : safeError;
      if (safeModels.length) return res.json({ ok: true, kind, id, models: safeModels, from: 'live' });
      if (declared.length) {
        const warning = up.ok ? 'provider tidak mengembalikan model — pakai model di config'
          : ('live gagal (' + detail + ') — pakai model di config');
        return res.json({ ok: true, kind, id, models: declared, from: 'config', warning });
      }
      if (up.ok) return res.json({ ok: true, kind, id, models: [], from: 'live' });
      return bad(res, 502, 'gagal mengambil model provider: ' + detail);
    }
    if (declared.length) return res.json({ ok: true, kind, id, models: declared, from: 'config' });
    return bad(res, 400, 'provider tidak punya baseURL valid maupun daftar model');
  }
  if (kind === 'cli') {
    const def = CLIENTS.find(c => c.id === id);
    if (!def) return bad(res, 404, 'CLI tidak dikenal: ' + id);
    return res.json({ ok: true, kind, id, models: Array.isArray(def.defaultModels) ? def.defaultModels : [], from: 'registry' });
  }
  return bad(res, 400, 'kind harus "provider" atau "cli"');
}));

app.post('/api/providers/:id/playground', wrap(async (req, res) => {
  const id = req.params.id;
  const provider = registeredProviders().find(([providerId]) => providerId === id)?.[1];
  if (!provider) return bad(res, 404, 'Provider tidak ditemukan');
  const baseURL = normalizeEndpoint(provider.options?.baseURL);
  if (!isHttpUrl(baseURL) || baseURL === endpointUrl()) return bad(res, 400, 'Base URL provider tidak valid untuk Playground');
  const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
  if (!model || !prompt) return bad(res, 400, 'Model dan prompt wajib diisi');

  const started = Date.now();
  const apiKey = typeof provider.options?.apiKey === 'string' ? provider.options.apiKey : '';
  const redact = value => apiKey ? String(value).split(apiKey).join('[disembunyikan]') : String(value);
  let status = 0;
  let error = null;
  let content = '';
  let tokens = null;
  try {
    const upstream = await fetch(baseURL + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}) },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: false }),
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      redirect: 'error'
    });
    status = upstream.status;
    const data = await upstream.json().catch(() => null);
    error = detectBodyError(data);
    if (!error && (!upstream.ok || !Array.isArray(data?.choices) || !data.choices.length)) {
      error = { code: upstream.ok ? 'invalid_response' : 'http_' + status, message: upstream.ok ? 'Respons chat provider tidak valid' : 'HTTP ' + status };
    }
    if (!error) {
      content = redact(data.choices[0]?.message?.content ?? '');
      const upstreamUsage = data.usage;
      if (upstreamUsage && typeof upstreamUsage === 'object') {
        const promptTokens = Math.max(0, Number(upstreamUsage.prompt_tokens) || 0);
        const completionTokens = Math.max(0, Number(upstreamUsage.completion_tokens) || 0);
        tokens = { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: Number(upstreamUsage.total_tokens) || promptTokens + completionTokens };
      }
    }
  } catch (e) {
    error = e.name === 'TimeoutError'
      ? { code: 'timeout', message: 'Waktu tunggu provider habis' }
      : { code: 'network_error', message: 'Provider tidak dapat dihubungi' };
  }
  const latencyMs = Date.now() - started;
  const detail = error && { code: redact(error.code).slice(0, 100), message: redact(error.message).slice(0, 300) };
  const attempt = { provider: id, model, status, ok: !detail, latencyMs, ...tokens };
  usage.record({ ...attempt, time: started, client: 'playground', source: tokens ? 'upstream' : null, error: detail?.message || '', providerAttempts: [attempt] });
  return res.json({ ok: !detail, status, model, content, usage: tokens, latencyMs, error: detail });
}));

/* ---------------- CLI integration ---------------- */
const CONNECT_TARGETS = ['kilo', 'opencode'];

// Token per CLI dipastikan ada sejak awal supaya atribusi pemakaian lengkap.
function ensureClientTokens() {
  settings.ensureToken('default');
  for (const id of CONNECT_TARGETS) settings.ensureToken(id);
  return settings.tokensMap();
}

const cliSyncErrors = new Map();

function syncConnectedClients() {
  clientsCache = null;
  for (const id of CONNECT_TARGETS) {
    const { path: filePath } = resolveTarget(id);
    try {
      const { data } = readJsonFile(filePath);
      const entry = data?.provider?.[ROUTER_PROVIDER_ID];
      if (entry) {
        const desired = routerEntry(id);
        const models = Object.fromEntries(Object.entries(desired.models).map(([name, model]) => [
          name, { ...entry.models?.[name], ...model }
        ]));
        const options = { ...entry.options, ...desired.options };
        const haveModels = Object.keys(entry.models || {});
        const sameModels = Object.keys(models).length === haveModels.length &&
          haveModels.every(name => Object.hasOwn(models, name) && models[name].name === entry.models[name]?.name);
        if (!sameModels || entry.options?.baseURL !== options.baseURL || entry.options?.apiKey !== options.apiKey) {
          data.provider[ROUTER_PROVIDER_ID] = { ...entry, options, models };
          writeJsonFile(filePath, data);
        }
      }
      cliSyncErrors.delete(id);
    } catch (e) {
      const reason = e.code || (e instanceof SyntaxError || /tidak valid/.test(e.message) ? 'JSON konfigurasi tidak valid' : 'konfigurasi tidak bisa disimpan');
      cliSyncErrors.set(id, reason);
      log.warn('CLI config sync failed', { target: id, reason });
    }
  }
}

app.get('/api/cli-info', wrap((req, res) => {
  const tokens = ensureClientTokens();
  const token = tokens.default;
  const endpoint = endpointUrl();
  const pools = Object.values(store.read().pools).map(p => ({
    name: p.name,
    model: p.model || p.name,
    models: poolModels(p).map(m => ({ id: m.id, model: m.model || m.id })),
    baseURL: p.baseURL,
    source: p.source || '',
    type: p.type || 'single',
    keys: p.keys.length
  }));
  const targets = {};
  for (const id of CONNECT_TARGETS) {
    const info = resolveTarget(id);
    const targetToken = tokens[id] || '';
    const t = { label: info.label, path: info.path, token: targetToken, exists: false, connected: false, stale: false, staleReason: null, error: null };
    try {
      const r = readJsonFile(info.path);
      t.exists = r.exists;
      const entry = r.exists && r.data && typeof r.data === 'object' && r.data.provider && r.data.provider[ROUTER_PROVIDER_ID];
      if (entry) {
        t.connected = true;
        const opts = entry.options || {};
        const reasons = [];
        if (opts.baseURL !== endpoint) reasons.push('baseURL');
        if (opts.apiKey !== targetToken) reasons.push('token');
        const wantModels = allModelIds().sort();
        const haveModels = entry.models && typeof entry.models === 'object' && !Array.isArray(entry.models)
          ? Object.keys(entry.models).sort() : [];
        if (wantModels.length !== haveModels.length || wantModels.some((m, i) => m !== haveModels[i])) reasons.push('model');
        t.stale = reasons.length > 0;
        t.staleReason = reasons.length ? reasons.join(', ') : null;
      }
    } catch (e) {
      t.error = 'Konfigurasi CLI tidak bisa dibaca';
    }
    if (cliSyncErrors.has(id)) t.error = 'Sinkronisasi otomatis gagal: ' + cliSyncErrors.get(id);
    targets[id] = t;
  }
  res.json({ endpoint, token, tokens, port: PORT, pools, targets, providerId: ROUTER_PROVIDER_ID, keyHealth: { enabled: config.keyHealthEnabled, intervalMs: config.keyHealthIntervalMs, lastRunAt: keyHealthState.lastRunAt, lastRoundMs: keyHealthState.lastRoundMs, tested: keyHealthState.tested, failed: keyHealthState.failed, running: keyHealthState.running } });
}));

app.post('/api/connect/:target', wrap((req, res) => {
  const info = resolveTarget(req.params.target);
  if (!info) return bad(res, 404, 'target harus "kilo" atau "opencode"');
  const cfg = readClientsConfigOrThrow(info.path, info.schema);
  const providers = ensureProviderMap(cfg);
  const entry = routerEntry(req.params.target);
  providers[ROUTER_PROVIDER_ID] = entry;
  writeJsonFile(info.path, cfg);
  clientsCache = null;
  cliSyncErrors.delete(req.params.target);
  res.json({
    ok: true,
    target: req.params.target,
    path: info.path,
    providerId: ROUTER_PROVIDER_ID,
    baseURL: entry.options.baseURL,
    models: Object.keys(entry.models),
    backup: info.path + '.bak'
  });
}));

app.delete('/api/connect/:target', wrap((req, res) => {
  const info = resolveTarget(req.params.target);
  if (!info) return bad(res, 404, 'target harus "kilo" atau "opencode"');
  const r = readJsonFile(info.path);
  if (!r.exists || !r.data || typeof r.data !== 'object' || !r.data.provider || !r.data.provider[ROUTER_PROVIDER_ID]) {
    return res.json({ ok: true, target: req.params.target, path: info.path, removed: false });
  }
  delete r.data.provider[ROUTER_PROVIDER_ID];
  writeJsonFile(info.path, r.data);
  clientsCache = null;
  cliSyncErrors.delete(req.params.target);
  res.json({ ok: true, target: req.params.target, path: info.path, removed: true, backup: info.path + '.bak' });
}));

app.post('/api/settings/token', wrap((req, res) => {
  const body = req.body || {};
  const rawClient = body.client === undefined || body.client === null || body.client === '' ? 'default' : body.client;
  if (typeof rawClient !== 'string' || !isValidClientId(rawClient)) {
    return bad(res, 400, 'client tidak valid');
  }
  const client = rawClient.trim();
  // Hanya client yang dikenal (default, target connect, atau sudah punya token) yang boleh dirotasi.
  const existing = settings.tokensMap();
  const allowed = client === 'default' || CONNECT_TARGETS.includes(client) || Object.prototype.hasOwnProperty.call(existing, client);
  if (!allowed) return bad(res, 400, 'client tidak dikenal: ' + client);
  const rotated = settings.rotateToken(client);
  syncConnectedClients();
  res.json({ ok: true, client: rotated.client, token: rotated.token, tokens: settings.tokensMap() });
}));

// Harga per model (USD per 1 juta token) — bahan estimasi biaya & penegakan budget pool.
app.get('/api/settings/pricing', wrap((req, res) => {
  res.json({ ok: true, pricing: settings.pricingMap() });
}));

app.put('/api/settings/pricing', wrap((req, res) => {
  const raw = req.body && req.body.pricing !== undefined ? req.body.pricing : req.body;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return bad(res, 400, 'pricing harus objek { "nama model": { prompt, completion } }');
  }
  for (const [model, v] of Object.entries(raw)) {
    if (!String(model || '').trim()) return bad(res, 400, 'nama model tidak boleh kosong');
    const obj = typeof v === 'number' ? { prompt: v, completion: v } : v;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return bad(res, 400, 'harga model "' + model + '" harus angka atau { prompt, completion }');
    }
    for (const f of ['prompt', 'completion']) {
      const n = Number(obj[f]);
      if (!Number.isFinite(n) || n < 0) return bad(res, 400, 'harga "' + f + '" model "' + model + '" harus angka >= 0');
    }
  }
  res.json({ ok: true, pricing: settings.setPricing(raw) });
}));

/* ---------------- deteksi CLI/agent & monitoring ---------------- */
let clientsCache = null;

async function getClients(force) {
  if (!force && clientsCache && (Date.now() - clientsCache.scannedAt) < CLIENTS_CACHE_MS) return clientsCache;
  const tokens = ensureClientTokens();
  clientsCache = await scanClients({
    endpoint: endpointUrl(),
    port: PORT,
    excludePorts: [PROXY_PORT],
    tokens,
    modelNames: allModelIds(),
    env: process.env
  });
  return clientsCache;
}

app.get('/api/clients', wrap(async (req, res) => {
  res.json(await getClients(false));
}));

app.post('/api/clients/scan', wrap(async (req, res) => {
  res.json(await getClients(true));
}));

app.get('/api/stats', wrap((req, res) => {
  res.json(usage.stats({ range: String(req.query.range || 'today'), pricing: settings.pricingMap() }));
}));

/* ---------------- update aplikasi: status, cek, apply, SSE ---------------- */
app.get('/api/update', wrap((req, res) => {
  res.json(updateService.getState());
}));
app.get('/api/update/status', wrap((req, res) => {
  res.json(updateService.getState());
}));
app.post('/api/update/check', wrap(async (req, res) => {
  try {
    const st = await updateService.checkManual();
    res.json(st);
  } catch (e) {
    if (e && e.code === 'THROTTLED') {
      return res.status(429).json({ error: { message: e.message, type: 'rate_limit_error', code: 'update_check_throttled' } });
    }
    throw e;
  }
}));
app.post('/api/update/apply', wrap((req, res) => {
  const st = updateService.getState();
  if (updateService.isApplying()) {
    return res.status(409).json({ error: { message: 'update sedang berjalan', type: 'invalid_request_error', code: 'update_busy' } });
  }
  if (!st.enabled) {
    return res.status(409).json({ error: { message: 'pengecekan update dinonaktifkan (UPDATE_CHECK_ENABLED=false)', type: 'invalid_request_error', code: 'update_disabled' } });
  }
  if (!st.updateAvailable || !st.release) {
    return res.status(409).json({ error: { message: 'tidak ada update yang tersedia', type: 'invalid_request_error', code: 'no_update' } });
  }
  const want = req.body && req.body.version;
  if (want && normalizeVersion(want) !== st.latestVersion) {
    return res.status(409).json({ error: { message: 'versi target tidak cocok dengan rilis terbaru v' + st.latestVersion, type: 'invalid_request_error', code: 'version_mismatch' } });
  }
  const job = updateService.applyUpdate({ version: st.latestVersion, onRestart: () => restartForUpdate() });
  job.catch((e) => log.warn('update apply failed', { message: String(e && e.message || e) }));
  const next = updateService.getState();
  res.status(202).json({ ok: true, accepted: true, version: st.latestVersion, apply: next.apply });
}));
app.get('/api/update/events', (req, res) => {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const client = { res, ping: null };
  updateSseClients.add(client);
  sseWriteUpdate(res, updateService.getState());
  client.ping = setInterval(() => {
    try { res.write(': ping\n\n'); } catch (e) { /* koneksi putus */ }
  }, 25000);
  if (client.ping && typeof client.ping.unref === 'function') client.ping.unref();
  const cleanup = () => {
    try { clearInterval(client.ping); } catch (e) { /* abaikan */ }
    updateSseClients.delete(client);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
});

/* ---------------- mount gateway & errors ---------------- */
app.use('/v1', gateway.router);
app.use('/api', (req, res) => bad(res, 404, 'endpoint API tidak ditemukan'));

app.use((err, req, res, next) => {
  if (res.headersSent) return res.destroy();
  const isGateway = /^\/v1(\/|$)/.test(req.originalUrl || '');
  const gatewayError = (status, message, type) => res.status(status).json({
    error: { message, type: type || 'invalid_request_error', param: null, code: null }
  });
  if (err && err.type === 'entity.parse.failed') {
    return isGateway ? gatewayError(400, 'JSON permintaan tidak valid') : bad(res, 400, 'JSON permintaan tidak valid');
  }
  if (err && err.type === 'entity.too.large') {
    return isGateway ? gatewayError(413, 'body permintaan terlalu besar') : bad(res, 413, 'body permintaan terlalu besar');
  }
  log.error('unhandled request error', {
    path: req.originalUrl || req.url,
    message: String((err && err.message) || 'kesalahan server')
  });
  const message = (err && err.message) || 'kesalahan server';
  return isGateway ? gatewayError(500, message, 'api_error') : bad(res, 500, message);
});

/* ---------------- startup, TLS opsional, graceful shutdown ---------------- */
const useTls = Boolean(config.sslKeyPath && config.sslCertPath);

/* ---------- system tray: satu pemilik = proses server ---------- */
// Tray muncul saat server dijalankan dengan cara apa pun: `npm start`, `node server.js`,
// kykloo (autostart / manual) maupun `kykloo --server`. Nonaktif via --no-tray /
// KYKLOO_NO_TRAY=1 atau otomatis saat headless (Linux tanpa DISPLAY/WAYLAND_DISPLAY).
let trayHandle = null;
let restarting = false;

function dashboardUrl() {
  const shownHost = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : (HOST.includes(':') ? `[${HOST}]` : HOST);
  const scheme = useTls ? 'https' : 'http';
  return `${scheme}://${shownHost}:${PORT}`;
}

function openBrowser(url) {
  const plat = process.platform;
  let cmd, args;
  if (plat === 'win32') { cmd = 'cmd'; args = ['/c', 'start', '', url]; }
  else if (plat === 'darwin') { cmd = 'open'; args = [url]; }
  else { cmd = 'xdg-open'; args = [url]; }
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => { /* tanpa GUI/headless: URL tetap ada di log */ });
    child.unref();
  } catch (e) { /* gagal buka browser tidak fatal */ }
}

function trayDisabledReason() {
  if (process.argv.includes('--no-tray')) return 'flag --no-tray';
  const v = String(process.env.KYKLOO_NO_TRAY || '').trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return 'KYKLOO_NO_TRAY=' + v;
  if (!['win32', 'linux', 'darwin'].includes(process.platform)) return 'platform tidak didukung tray';
  return '';
}

function closeTray() {
  const h = trayHandle;
  trayHandle = null;
  if (!h || typeof h.close !== 'function') return Promise.resolve();
  return Promise.resolve().then(() => h.close()).catch(() => {});
}

// PID file: dipakai launcher (`kykloo update`) untuk mendeteksi/menghentikan server yang berjalan.
function writePidFile() {
  try {
    fs.writeFileSync(PID_FILE, JSON.stringify({
      pid: process.pid,
      host: HOST,
      port: PORT,
      version: APP_VERSION,
      startedAt: new Date().toISOString()
    }) + '\n');
  } catch (e) { /* PID file bukan hal fatal */ }
}
function removePidFile() {
  try {
    const raw = fs.readFileSync(PID_FILE, 'utf8');
    let owner = null;
    try { owner = JSON.parse(raw).pid; } catch (e) { owner = null; }
    if (owner && owner !== process.pid) return; // milik proses lain
    fs.unlinkSync(PID_FILE);
  } catch (e) { /* sudah tidak ada */ }
}

// Spawn ulang server detached setelah server lama menutup port.
function spawnReplacement() {
  const script = process.argv[1] || __filename;
  const args = [script, ...process.argv.slice(2)];
  const logPath = process.env.KYKLOO_LOG_FILE || path.join(__dirname, 'kykloo.log');
  let out = 'ignore';
  try { out = fs.openSync(logPath, 'a'); } catch (e) { out = 'ignore'; }
  try {
    const child = spawn(process.execPath, args, {
      cwd: __dirname,
      env: process.env,
      detached: true,
      stdio: ['ignore', out, out],
      windowsHide: true
    });
    child.on('error', () => { /* log tidak tersedia — server lama tetap berhenti */ });
    child.unref();
  } catch (e) { /* gagal spawn pengganti — log error */ }
  if (typeof out === 'number') { try { fs.closeSync(out); } catch (e) { /* abaikan */ } }
}

function restartProcess(source, delayMs) {
  if (restarting || shuttingDown) return;
  restarting = true;
  log.info('restart requested', { source });
  const finish = () => {
    removePidFile();
    spawnReplacement();
    process.exit(0);
  };
  const closeAndSpawn = () => {
    closeUpdateStreams();
    try { if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections(); } catch (e) { /* abaikan */ }
    try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); } catch (e) { /* abaikan */ }
    const force = setTimeout(finish, 5000);
    force.unref();
    server.close(() => { clearTimeout(force); finish(); });
  };
  // Beri tray waktu menutup binary-nya, lalu tutup listener dan spawn pengganti.
  const schedule = () => {
    const kicked = closeTray();
    if (delayMs > 0) {
      const t = setTimeout(() => {
        if (kicked && typeof kicked.then === 'function') kicked.then(closeAndSpawn, closeAndSpawn);
        else closeAndSpawn();
      }, delayMs);
      if (t && typeof t.unref === 'function') t.unref();
    } else if (kicked && typeof kicked.then === 'function') kicked.then(closeAndSpawn, closeAndSpawn);
    else closeAndSpawn();
  };
  schedule();
}

function restartFromTray() {
  restartProcess('tray', 0);
}

// Dipanggil setelah file update terpasang. Beri jeda singkat agar respons 202 + SSE
// "restarting" terkirim ke dashboard sebelum koneksi ditutup dan proses diganti.
function restartForUpdate() {
  restartProcess('update', 600);
  // Jangan resolve sampai proses keluar: status tetap "restarting" bagi klien.
  return new Promise(() => {});
}

function startTray() {
  const disabled = trayDisabledReason();
  if (disabled) {
    log.info('tray disabled', { reason: disabled });
    return;
  }
  const { createTray } = require('./lib/tray');
  const { createAutostart } = require('./lib/autostart');
  const auto = createAutostart();
  const res = createTray({
    autostartEnabled: auto.status().enabled,
    tooltip: `Kyklóo Proxy — berjalan di ${dashboardUrl()}`,
    onOpen: () => openBrowser(dashboardUrl()),
    onRestart: () => restartFromTray(),
    onToggleAutostart: () => {
      try {
        const r = auto.toggle();
        if (res && res.updateAutostartLabel) res.updateAutostartLabel(r.enabled);
        log.info('autostart changed', { enabled: r.enabled, platform: r.platform, file: r.file });
      } catch (e) {
        log.warn('autostart toggle failed', { message: String(e && e.message || e) });
      }
    },
    onQuit: () => shutdown('tray')
  });
  if (!res.ok) {
    log.info('tray unavailable', { reason: res.reason });
    return;
  }
  trayHandle = res;
  if (res.ready && typeof res.ready.then === 'function') {
    res.ready.then((ok) => {
      if (ok) log.info('tray active', { platform: process.platform, tooltip: `Kyklóo Proxy — berjalan di ${dashboardUrl()}` });
      else {
        if (trayHandle === res) trayHandle = null;
        log.warn('tray failed to start', { platform: process.platform });
      }
    }).catch(() => {});
  }
}

function onListen() {
  writePidFile();
  updateService.start();
  // Pastikan settings.json + token (default + per CLI) ada sejak awal.
  ensureClientTokens();
  syncConnectedClients();
  const shownHost = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : (HOST.includes(':') ? `[${HOST}]` : HOST);
  const scheme = useTls ? 'https' : 'http';
  log.info('kykloo started', {
    version: APP_VERSION,
    env: config.envName,
    tls: useTls,
    url: `${scheme}://${shownHost}:${PORT}`,
    dashboard: `${scheme}://${shownHost}:${PORT}`,
    gateway: endpointUrl(),
    pools: POOLS_PATH,
    usage: USAGE_PATH,
    opencode: opencodeConfigPath(),
    kilo: kiloConfigPath()
  });
  startTray();
}

let server;
if (useTls) {
  const tlsOptions = {
    key: fs.readFileSync(config.sslKeyPath),
    cert: fs.readFileSync(config.sslCertPath)
  };
  server = https.createServer(tlsOptions, app);
} else {
  server = http.createServer(app);
}
// Port fallback otomatis: bila port utama sibuk (EADDRINUSE), coba port berikutnya
// (+1, +2, …) sampai ketemu yang bebas. Port aktif dicatat ke PORT/config.port
// supaya semua URL (endpoint gateway, dashboard, snippet CLI) memakai port yang benar.
const MAX_PORT_ATTEMPTS = 20;
let portAttempts = 0;
// onListen dipasang sekali (once) agar tidak menumpuk saat retry listen() karena fallback port.
server.once('listening', onListen);
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    portAttempts += 1;
    if (portAttempts >= MAX_PORT_ATTEMPTS) {
      log.error('port in use — port cadangan habis', { requested: config.port, attempts: portAttempts });
      process.exit(1);
      return;
    }
    const nextPort = PORT + 1;
    log.warn('port utama sibuk — pindah ke port cadangan', { from: PORT, to: nextPort });
    PORT = nextPort;
    config.port = nextPort;
    server.listen(PORT, HOST);
  } else {
    log.error('server error', { message: String(err && err.message || err) });
    process.exit(1);
  }
});
server.listen(PORT, HOST);

// Graceful shutdown: berhenti menerima koneksi baru, tunggu yang berjalan
// selesai, lalu exit. Force-exit setelah 10s bila ada koneksi menggantung
// (mis. SSE streaming yang tidak pernah selesai).
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('shutdown started', { signal });
  updateService.stop();
  closeUpdateStreams();
  removePidFile();
  const force = setTimeout(() => {
    log.warn('shutdown forced after 10s', { signal, reason: 'koneksi masih terbuka' });
    process.exit(0);
  }, 10000);
  force.unref();
  const finishExit = (code) => {
    clearTimeout(force);
    const closed = closeTray();
    if (closed && typeof closed.then === 'function') closed.then(() => process.exit(code), () => process.exit(code));
    else process.exit(code);
  };
  server.close((err) => {
    if (err) {
      log.error('server close error', { message: String(err && err.message || err) });
      finishExit(1);
      return;
    }
    log.info('shutdown complete', { signal });
    finishExit(0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
