// test/test-prod.mjs — test production readiness (health, rate limit, security
// headers, structured logging, graceful shutdown, TLS, backup, metrics, config).
// Semua sandbox: HOME/XDG di /tmp, port 3996-3997, tidak menyentuh config asli.
import { spawn } from 'child_process';
import { execSync } from 'child_process';
import { writeFileSync, rmSync, mkdirSync, readdirSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';
import https from 'node:https';
import net from 'node:net';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { loadConfig, parseEnvLine } = require('../lib/config.js');

const PORT = 3996;
const PROXY_TEST_PORT = 3997;
const SANDBOX = '/tmp/opencode/kykloo-prod-test';
const ROOT = process.cwd();

let passed = 0;
let failed = 0;
const log = (m) => console.log(m);
const pass = (m) => { passed++; log(`PASS  ${m}`); };
const fail = (m) => { failed++; log(`FAIL  ${m}`); };
const assert = (cond, m) => cond ? pass(m) : fail(m);

function setupSandbox() {
  rmSync(SANDBOX, { recursive: true, force: true });
  mkdirSync(SANDBOX, { recursive: true });
  mkdirSync(join(SANDBOX, 'xdg'), { recursive: true });
}

function baseEnv(overrides = {}) {
  return {
    ...process.env,
    HOME: SANDBOX,
    XDG_CONFIG_HOME: join(SANDBOX, 'xdg'),
    OPENCODE_CONFIG: join(SANDBOX, 'xdg', 'opencode', 'opencode.json'),
    KILO_CONFIG: join(SANDBOX, 'xdg', 'kilo', 'kilo.json'),
    PORT: String(PORT),
    PROXY_PORT: String(PROXY_TEST_PORT),
    POOLS_PATH: join(SANDBOX, 'pools.json'),
    SETTINGS_PATH: join(SANDBOX, 'settings.json'),
    USAGE_PATH: join(SANDBOX, 'usage.jsonl'),
    KYKLOO_NO_TRAY: '1',
    UPDATE_CHECK_ENABLED: 'false',
    KYKLOO_PID_FILE: join(SANDBOX, 'kykloo.pid'),
    ...overrides
  };
}

function startServer(script, envOverrides = {}, waitPortNum = PORT) {
  const env = baseEnv(envOverrides);
  // Jangan wariskan NODE_ENV shell kecuali di-override eksplisit.
  if (!('NODE_ENV' in envOverrides)) delete env.NODE_ENV;
  const out = { stdout: [], stderr: [] };
  const proc = spawn(process.execPath, [script], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.on('data', (d) => out.stdout.push(d.toString()));
  proc.stderr.on('data', (d) => out.stderr.push(d.toString()));
  out.combined = () => out.stdout.join('') + out.stderr.join('');
  out.proc = proc;
  // Tunggu port terbuka (polling TCP, maks 10s).
  return waitPort(waitPortNum).then(() => out).catch((e) => {
    try { proc.kill('SIGKILL'); } catch {}
    throw e;
  });
}

function waitPort(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    function tryConnect() {
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(); });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > deadline) reject(new Error(`port ${port} tidak siap setelah ${timeoutMs}ms`));
        else setTimeout(tryConnect, 200);
      });
    }
    tryConnect();
  });
}

function waitExit(proc, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
      resolve({ code: null, timedOut: true });
    }, timeoutMs);
    proc.once('exit', (code) => { clearTimeout(t); resolve({ code, timedOut: false }); });
  });
}

async function stopServer(srv) {
  if (!srv || !srv.proc || srv.proc.exitCode !== null) return { code: null, timedOut: false };
  srv.proc.kill('SIGTERM');
  return waitExit(srv.proc);
}

async function getJSON(pathname, port = PORT, opts = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, opts);
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, headers: res.headers, body };
}

/* ============ Instance A: health, headers, metrics, backup, graceful ============ */
async function testInstanceA() {
  log('\n--- Instance A: health / headers / metrics / backup / shutdown ---');
  const srv = await startServer('server.js');

  // T1: health ok saat semua sehat.
  let r = await getJSON('/health');
  assert(r.status === 200 && r.body && r.body.status === 'ok', 'T1 /health → 200 status ok');
  assert(r.body && r.body.app === 'kykloo' && typeof r.body.version === 'string', 'T1 /health berisi app+version');
  assert(r.body && r.body.checks && r.body.checks.pools.status === 'ok' && r.body.checks.settings.status === 'ok' && r.body.checks.usage.status === 'ok', 'T1 /health checks pools/settings/usage ok');

  // T1b: health jujur saat pools.json rusak → 503 degraded (S1).
  writeFileSync(join(SANDBOX, 'pools.json'), '{pools broken json');
  r = await getJSON('/health');
  assert(r.status === 503 && r.body && r.body.status === 'degraded', 'T1b /health → 503 degraded saat pools.json rusak');
  assert(r.body && r.body.checks.pools.status === 'error', 'T1b checks.pools status error');
  // Pulihkan.
  writeFileSync(join(SANDBOX, 'pools.json'), JSON.stringify({ pools: {} }, null, 2));
  r = await getJSON('/health');
  assert(r.status === 200, 'T1b /health ok lagi setelah pools.json diperbaiki');

  // T3: security headers.
  const resHtml = await fetch(`http://127.0.0.1:${PORT}/`);
  const csp = resHtml.headers.get('content-security-policy') || '';
  assert(csp.includes("default-src 'self'") && csp.includes("'unsafe-inline'"), 'T3 CSP default-src self + unsafe-inline (inline UI tetap jalan)');
  assert(resHtml.headers.get('x-content-type-options') === 'nosniff', 'T3 X-Content-Type-Options nosniff');
  assert(resHtml.headers.get('x-frame-options') === 'SAMEORIGIN', 'T3 X-Frame-Options SAMEORIGIN');
  assert((resHtml.headers.get('referrer-policy') || '').includes('strict-origin'), 'T3 Referrer-Policy strict-origin-when-cross-origin');
  assert((resHtml.headers.get('permissions-policy') || '').includes('camera=()'), 'T3 Permissions-Policy camera=()');
  const resApi = await getJSON('/api/pools');
  assert(resApi.headers.get('cache-control') === 'no-store', 'T3 /api Cache-Control no-store');

  // T5: metrics Prometheus.
  const resMet = await fetch(`http://127.0.0.1:${PORT}/metrics`);
  const metBody = await resMet.text();
  assert(resMet.status === 200 && (resMet.headers.get('content-type') || '').startsWith('text/plain'), 'T5 /metrics 200 text/plain');
  assert(metBody.includes('# TYPE kykloo_uptime_seconds counter') && metBody.includes('kykloo_pools ') && metBody.includes('kykloo_keys_total '), 'T5 /metrics berisi uptime/pools/keys gauge');

  // T7 (backup): 7 tulis pools → .bak + rotasi arsip ≤ 5 (S6).
  for (let i = 1; i <= 7; i++) {
    await getJSON('/api/pools', PORT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'pool-' + i, baseURL: 'https://api.example.com/v1', keys: ['sk-test-' + i] })
    });
  }
  const files = readdirSync(SANDBOX);
  const bakLatest = files.filter(f => f === 'pools.json.bak');
  const bakArchives = files.filter(f => f.startsWith('pools.json.bak-'));
  assert(bakLatest.length === 1, 'T7 pools.json.bak ada setelah tulis berulang');
  assert(bakArchives.length >= 1 && bakArchives.length <= 5, `T7 arsip backup ter-rotasi (dapat ${bakArchives.length}, maks 5)`);

  // T7a: graceful shutdown idle → exit 0 dalam batas wajar.
  const t0 = Date.now();
  const exit = await stopServer(srv);
  const elapsed = Date.now() - t0;
  const out = srv.combined();
  assert(exit.code === 0 && !exit.timedOut, `T7a SIGTERM → exit 0 (dapat ${exit.code}, ${elapsed}ms)`);
  assert(elapsed < 13000, `T7a shutdown bounded <13s (${elapsed}ms)`);
  assert(out.includes('shutdown complete') || out.includes('shutdown forced'), 'T7a log shutdown tercatat');
}

/* ============ Instance B: rate limit aktif ============ */
async function testInstanceB() {
  log('\n--- Instance B: rate limit ---');
  const srv = await startServer('server.js', { RATE_LIMIT_MAX: '5', RATE_LIMIT_GATE_MAX: '3', RATE_LIMIT_WINDOW_MS: '60000', TRUST_PROXY: 'true' });

  // T2: 8 request → 5 lolos, sisanya 429 + header (S2).
  const statuses = [];
  let lastHeaders = null;
  for (let i = 0; i < 8; i++) {
    const r = await getJSON('/api/pools');
    statuses.push(r.status);
    lastHeaders = r.headers;
  }
  const okCount = statuses.filter(s => s === 200).length;
  const limited = statuses.filter(s => s === 429).length;
  assert(okCount === 5 && limited === 3, `T2 rate limit: 5×200 + 3×429 (dapat ${okCount} ok, ${limited} 429)`);
  assert(lastHeaders.get('retry-after') !== null && lastHeaders.get('x-ratelimit-limit') === '5', 'T2 429 membawa Retry-After + X-RateLimit-Limit');

  // R1: TRUST_PROXY=true → X-Forwarded-For berbeda = bucket berbeda (semua 200).
  const xffStatuses = [];
  for (let i = 1; i <= 6; i++) {
    const r = await getJSON('/api/pools', PORT, { headers: { 'X-Forwarded-For': `10.0.0.${i}` } });
    xffStatuses.push(r.status);
  }
  assert(xffStatuses.every(s => s === 200), `R1 trust proxy: 6 IP XFF berbeda semua 200 (dapat ${xffStatuses.filter(s => s === 200).length}/6)`);

  // R2: 429 di /v1 berbentuk OpenAI { error: { message, type, code } }.
  let v1Last = null;
  for (let i = 0; i < 4; i++) {
    v1Last = await getJSON('/v1/models');
  }
  assert(v1Last && v1Last.status === 429, `R2 /v1 request ke-4 (max 3) → 429 (dapat ${v1Last && v1Last.status})`);
  const err = v1Last && v1Last.body && v1Last.body.error;
  assert(err && typeof err === 'object' && typeof err.message === 'string' && err.type === 'api_error' && err.code === 'rate_limit_exceeded', 'R2 429 /v1 berbentuk OpenAI (message/type/code)');

  await stopServer(srv);
}

/* ============ Instance C: rate limit mati ============ */
async function testInstanceC() {
  log('\n--- Instance C: rate limit disabled ---');
  const srv = await startServer('server.js', { RATE_LIMIT_ENABLED: 'false', RATE_LIMIT_MAX: '2' });
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await getJSON('/api/pools')).status);
  assert(statuses.every(s => s === 200), 'T2b RATE_LIMIT_ENABLED=false → semua 200 tanpa limit');
  await stopServer(srv);
}

/* ============ Instance D: structured logging (produksi) ============ */
async function testInstanceD() {
  log('\n--- Instance D: structured logging ---');
  const srv = await startServer('server.js', { NODE_ENV: 'production', RATE_LIMIT_MAX: '1000' });

  // T4: startup log JSON + request log tanpa secret (S4).
  const r = await getJSON('/api/quick-connect', PORT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ presetId: 'openai', apiKey: 'sk-secret-abc123-do-not-log' })
  });
  assert(r.status === 200, 'T4 quick-connect via server production ok');
  // Beri waktu request log flush.
  await new Promise(res => setTimeout(res, 300));
  const out = srv.combined();
  const jsonLines = out.split('\n').filter(l => l.trim().startsWith('{')).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  assert(jsonLines.length > 0, 'T4 NODE_ENV=production → log JSON per baris');
  assert(jsonLines.some(l => l.app === 'kykloo' && l.msg === 'kykloo started' && l.level === 'info'), 'T4 baris startup JSON (app/msg/level)');
  assert(jsonLines.some(l => l.msg && String(l.msg).includes('POST /api/quick-connect') && l.status === 200 && l.durationMs !== undefined), 'T4 request log: method/path/status/durationMs');
  assert(!out.includes('sk-secret-abc123-do-not-log'), 'T4 secret API key TIDAK bocor ke log');

  await stopServer(srv);
}

/* ============ Instance E: TLS opsional ============ */
async function testInstanceE() {
  log('\n--- Instance E: TLS ---');
  // Generate self-signed cert (S7).
  execSync('openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 1 -nodes -subj "/CN=localhost"', { cwd: SANDBOX, stdio: 'ignore' });
  assert(existsSync(join(SANDBOX, 'key.pem')) && existsSync(join(SANDBOX, 'cert.pem')), 'T6 openssl self-signed cert dibuat');

  const srv = await startServer('server.js', {
    SSL_KEY_PATH: join(SANDBOX, 'key.pem'),
    SSL_CERT_PATH: join(SANDBOX, 'cert.pem')
  });

  const data = await new Promise((resolve, reject) => {
    const req = https.get({ host: '127.0.0.1', port: PORT, path: '/health', rejectUnauthorized: false }, (res) => {
      let body = '';
      res.on('data', (c) => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => { req.destroy(new Error('timeout')); });
  }).catch(e => ({ status: 0, body: String(e && e.message || e) }));

  let parsed = null;
  try { parsed = JSON.parse(data.body); } catch {}
  assert(data.status === 200 && parsed && parsed.status === 'ok', 'T6 HTTPS /health → 200 ok (TLS aktif via env)');
  const outE = srv.combined();
  assert(outE.includes('tls=true') || outE.includes('"tls":true'), 'T6 startup log menandai tls true');

  await stopServer(srv);
}

/* ============ Instance F: shutdown paksa dengan koneksi menggantung ============ */
async function testInstanceF() {
  log('\n--- Instance F: graceful shutdown dengan koneksi menggantung ---');
  const srv = await startServer('server.js');

  // Buka socket raw, kirim header parsial (request tidak pernah selesai).
  const sock = net.connect(PORT, '127.0.0.1');
  await new Promise((resolve, reject) => {
    sock.once('connect', resolve);
    sock.once('error', reject);
  });
  sock.write('GET /health HTTP/1.1\r\nHost: localhost\r\n'); // tanpa CRLF penutup

  const t0 = Date.now();
  srv.proc.kill('SIGTERM');
  const exit = await waitExit(srv.proc, 15000);
  const elapsed = Date.now() - t0;
  sock.destroy();

  assert(exit.code === 0 && !exit.timedOut, `T7b SIGTERM dengan koneksi menggantung → exit 0 (dapat ${exit.code}, ${elapsed}ms)`);
  assert(elapsed < 13000, `T7b force-exit bounded <13s (${elapsed}ms)`);
  assert(srv.combined().includes('shutdown forced') || srv.combined().includes('shutdown complete'), 'T7b log shutdown tercatat');
}

/* ============ Instance G: proxy health ============ */
async function testInstanceG() {
  log('\n--- Instance G: proxy.js health ---');
  const srv = await startServer('proxy.js', { PROXY_PORT: String(PROXY_TEST_PORT) }, PROXY_TEST_PORT);
  const r = await getJSON('/health', PROXY_TEST_PORT);
  assert(r.status === 200 && r.body && r.body.app === 'kykloo-proxy' && r.body.status === 'ok', 'T10 proxy /health → 200 ok (app kykloo-proxy)');
  // R3: proxy juga punya /metrics (Prometheus text).
  const resMet = await fetch(`http://127.0.0.1:${PROXY_TEST_PORT}/metrics`);
  const metBody = await resMet.text();
  assert(resMet.status === 200 && (resMet.headers.get('content-type') || '').startsWith('text/plain') && metBody.includes('kykloo_pools '), 'R3 proxy /metrics → 200 text/plain (gauge pools)');
  await stopServer(srv);
}

/* ============ Instance H: auto key-health (test key terjadwal) ============ */
async function testInstanceH() {
  log('\n--- Instance H: auto key-health ---');
  const H_PORT = 3995;
  const srv = await startServer('server.js', {
    PORT: String(H_PORT),
    KEY_HEALTH_ENABLED: 'true',
    KEY_HEALTH_INTERVAL_MS: '1000',
    POOLS_PATH: join(SANDBOX, 'h-pools.json'),
    SETTINGS_PATH: join(SANDBOX, 'h-settings.json'),
    USAGE_PATH: join(SANDBOX, 'h-usage.jsonl'),
    HOME: join(SANDBOX, 'h-home'),
    XDG_CONFIG_HOME: join(SANDBOX, 'h-xdg')
  }, H_PORT);
  const H_BASE = 'http://127.0.0.1:' + H_PORT;
  const info = await getJSON('/api/cli-info', H_PORT);
  const defToken = info.body && info.body.tokens && info.body.tokens.default;
  assert(typeof defToken === 'string' && defToken.length > 10, 'T11 token default tersedia via cli-info');
  // Pool health-a: key1 = token client default (GET /v1/models → 200), key2 palsu (→ 401).
  const post = await fetch(H_BASE + '/api/pools', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'health-a', baseURL: H_BASE + '/v1', keys: [defToken, 'sk-fake-health'] })
  });
  const postData = await post.json();
  assert(postData.ok === true, 'T11 pool health-a dibuat');
  // Polling: round pertama ~1s setelah start, interval 1s → lastTestedAt semua key terisi.
  let keys = null;
  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 400));
    const d = await getJSON('/api/pools', H_PORT);
    keys = d.body && d.body.pools && d.body.pools['health-a'] && d.body.pools['health-a'].keys;
    if (keys && keys.length === 2 && keys.every(k => k.lastTestedAt > 0)) break;
  }
  assert(keys && keys.length === 2 && keys.every(k => k.lastTestedAt > 0), 'T11 auto key-health: lastTestedAt semua key terisi ' + JSON.stringify(keys && keys.map(k => k.lastTestedAt)));
  assert(keys && keys[0].lastError === '', 'T11 key sehat → lastError kosong');
  assert(keys && typeof keys[1].lastError === 'string' && keys[1].lastError !== '', 'T11 key 401 → lastError tercatat ' + JSON.stringify(keys && keys[1].lastError));
  const info2 = await getJSON('/api/cli-info', H_PORT);
  const kh = info2.body && info2.body.keyHealth;
  assert(kh && kh.enabled === true && kh.intervalMs === 1000 && kh.tested >= 2, 'T11 cli-info keyHealth: config + stats round ' + JSON.stringify(kh));
  await stopServer(srv);
}

/* ============ Unit: config & .env ============ */
function testConfigUnit() {
  log('\n--- Unit: lib/config.js ---');
  // parseEnvLine.
  assert(parseEnvLine('# komentar') === null, 'T9 parseEnvLine: komentar → null');
  assert(parseEnvLine('tanpa-eq') === null, 'T9 parseEnvLine: tanpa = → null');
  const p1 = parseEnvLine('KEY=value');
  assert(p1 && p1.key === 'KEY' && p1.val === 'value', 'T9 parseEnvLine: KEY=value');
  const p2 = parseEnvLine('KEY="quoted value"');
  assert(p2 && p2.val === 'quoted value', 'T9 parseEnvLine: kutip ganda dibuang');

  // .env + .env.production dimuat, tidak menimpa env yang sudah ada.
  const tmp = join(SANDBOX, 'cfg');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(tmp, '.env'), 'PORT=4321\nRATE_LIMIT_MAX=42\nBACKUP_MAX=3\nLOG_FORMAT=json\n');
  writeFileSync(join(tmp, '.env.production'), 'PORT=4567\n');

  const saved = { PORT: process.env.PORT, RATE_LIMIT_MAX: process.env.RATE_LIMIT_MAX, BACKUP_MAX: process.env.BACKUP_MAX, LOG_FORMAT: process.env.LOG_FORMAT, NODE_ENV: process.env.NODE_ENV };
  delete process.env.PORT; delete process.env.RATE_LIMIT_MAX; delete process.env.BACKUP_MAX; delete process.env.LOG_FORMAT; delete process.env.NODE_ENV;
  try {
    const emptyDir = join(tmp, 'empty');
    mkdirSync(emptyDir, { recursive: true });
    const cfgDefault = loadConfig({ root: emptyDir });
    assert(cfgDefault.port === 27110 && cfgDefault.proxyPort === 4000, 'T9 default port server 27110 (PROXY_PORT fallback 4000)');

    const cfgDev = loadConfig({ root: tmp });
    assert(cfgDev.port === 4321 && cfgDev.rateLimitMax === 42 && cfgDev.backupMax === 3 && cfgDev.logFormat === 'json', 'T9 .env dimuat: PORT/RATE_LIMIT_MAX/BACKUP_MAX/LOG_FORMAT');

    process.env.NODE_ENV = 'production';
    const cfgProd = loadConfig({ root: tmp });
    // .env sudah memuat PORT=4321 ke process.env → .env.production tidak menimpa (env menang).
    assert(cfgProd.port === 4321 && cfgProd.logFormat === 'json', 'T9 .env.production: env yang sudah dimuat menang (tidak ditimpa)');
    assert(cfgProd.envFilesLoaded.includes('.env') && cfgProd.envFilesLoaded.includes('.env.production'), 'T9 kedua file env terdeteksi dimuat');

    // Fail-fast: PORT tidak valid → lempar dengan configErrors.
    process.env.NODE_ENV = 'development';
    process.env.PORT = 'bukan-angka';
    let threw = null;
    try { loadConfig({ root: tmp }); } catch (e) { threw = e; }
    assert(threw && threw.configErrors && threw.configErrors.some(e => e.includes('PORT')), 'T9 PORT invalid → throw configErrors (fail-fast)');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

async function run() {
  log('=== TEST PRODUCTION READINESS ===');
  setupSandbox();
  try {
    await testInstanceA();
    await testInstanceB();
    await testInstanceC();
    await testInstanceD();
    await testInstanceE();
    await testInstanceF();
    await testInstanceG();
    await testInstanceH();
    testConfigUnit();
  } catch (e) {
    fail('ERROR tak terduga: ' + (e && e.stack || e));
  } finally {
    rmSync(SANDBOX, { recursive: true, force: true });
  }
  log(`\n=== HASIL PROD: ${passed} PASS, ${failed} FAIL ===`);
  process.exit(failed > 0 ? 1 : 0);
}

run();