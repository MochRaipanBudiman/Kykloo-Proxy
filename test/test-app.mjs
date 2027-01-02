import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SB = '/tmp/opencode/iw/sandbox';
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(SB + '/home/.config/opencode', { recursive: true });
fs.mkdirSync(SB + '/xdg/opencode', { recursive: true });
fs.mkdirSync(SB + '/xdg/kilo', { recursive: true });
fs.mkdirSync(SB + '/bin', { recursive: true });
for (const bin of ['opencode', 'codex', 'aider']) {
  const p = SB + '/bin/' + bin;
  fs.writeFileSync(p, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(p, 0o755);
}

const APP_PORT = 3999;
const UP_PORT = 4100;
const BASE = `http://127.0.0.1:${APP_PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, cond, info = '') {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (info ? ' :: ' + info : '')); }
}

// ---------- mock upstream ----------
const received = [];
let flakyCount = 0;
const upstream = http.createServer((req, res) => {
  const key = (req.headers.authorization || '').replace('Bearer ', '');
  if (req.method === 'GET' && req.url === '/v1/models') {
    if (key === 'badkey') { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":"bad key"}'); }
    if (key === 'keyFail') { res.writeHead(403, { 'content-type': 'application/json' }); return res.end('{"error":"forbidden"}'); }
    if (key === 'ratekey') { res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '3' }); return res.end('{"error":"rate limited"}'); }
    // HTTP 200 tapi body menandakan key/akun bermasalah → test harus GAGAL.
    if (key === 'suspended200') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"error":{"code":"suspended","message":"account suspended"}}'); }
    if (key === 'bodyerr200') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"success":false,"code":"insufficient_quota","message":"quota habis"}'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ object: 'list', data: [{ id: 'up-model-b' }, { id: 'up-model-a' }] }));
  }
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    let parsed = {};
    try { parsed = JSON.parse(body); } catch {}
    received.push({ key, model: parsed.model, stream: !!parsed.stream, t: Date.now(), body: parsed });
    if (key === 'bodyerr200') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"error_code":"suspended","message":"account suspended"}'); }
    if (key === 'badkey' || key === 'key401') { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":"bad key"}'); }
    if (key === 'key402') { res.writeHead(402, { 'content-type': 'application/json' }); return res.end('{"error":"kuota habis"}'); }
    if (key === 'key402ra') { res.writeHead(402, { 'content-type': 'application/json', 'retry-after': '9' }); return res.end('{"error":"kuota habis"}'); }
    if (key === 'key408') { res.writeHead(408, { 'content-type': 'application/json' }); return res.end('{"error":"request timeout"}'); }
    // upstream menggantung tanpa header → gateway harus abort pada ATTEMPT_TIMEOUT_MS lalu failover.
    if (key === 'keySlow') { return; }
    if (key === 'keyFail') { res.writeHead(403, { 'content-type': 'application/json' }); return res.end('{"error":"forbidden"}'); }
    if (key === 'keyRate') { res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '5' }); return res.end('{"error":"rate limited"}'); }
    if (key === 'key500') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"error":"boom"}'); }
    if (key === 'flakykey') {
      flakyCount++;
      if (flakyCount === 1) { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"error":"transient flaky"}'); }
    }
    // POST /v1/embeddings — respons OpenAI-compatible sederhana (1 embedding per input);
    // diletakkan SESUDAH checks error per-key di atas supaya failover/cooldown embeddings teruji.
    if (req.url.endsWith('/embeddings')) {
      const input = parsed.input;
      const n = Math.max(1, typeof input === 'string' ? 1 : (Array.isArray(input) ? input.length : 1));
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        object: 'list',
        model: parsed.model || 'mock-embed',
        data: Array.from({ length: n }, (_, i) => ({ object: 'embedding', index: i, embedding: [0.1, 0.2, 0.3] })),
        usage: { prompt_tokens: 5 * n, total_tokens: 5 * n }
      }));
    }
    const firstContent = parsed.messages && parsed.messages[0] && parsed.messages[0].content;
    if (firstContent === 'badreq') { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"error":"bad request from upstream"}'); }
    if (parsed.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.on('error', () => {});
      const wantUsage = !!(parsed.stream_options && parsed.stream_options.include_usage) && firstContent !== 'streamnousage';
      let n = 0;
      const iv = setInterval(() => {
        n++;
        if (n <= 3) {
          const piece = n === 1 ? 'halo ' : (n === 2 ? 'dari ' : 'mock');
          res.write('data: ' + JSON.stringify({ id: 'cmpl-stream', object: 'chat.completion.chunk', model: 'mock-stream-model', choices: [{ index: 0, delta: { content: piece } }] }) + '\n\n');
        }
        if (n === 3) {
          clearInterval(iv);
          if (wantUsage) {
            res.write('data: ' + JSON.stringify({ id: 'cmpl-stream', object: 'chat.completion.chunk', model: 'mock-stream-model', choices: [], usage: { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 } }) + '\n\n');
          }
          // streamnodone: upstream menutup stream tanpa sentinel [DONE].
          res.end(firstContent === 'streamnodone' ? '' : 'data: [DONE]\n\n');
        }
      }, 300);
      return;
    }
    const noUsage = firstContent === 'nousage';
    const sysContent = parsed.messages && parsed.messages[0] && parsed.messages[0].role === 'system' ? String(parsed.messages[0].content || '') : '';
    const content = /Pecah tugas/.test(sysContent) ? '["Rancang arsitektur sistem","Implementasi modul inti","Review dan polish"]' : 'halo dari mock';
    const out = {
      id: 'cmpl-' + Date.now(),
      object: 'chat.completion',
      model: parsed.model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      servedBy: key,
      echo: parsed.messages
    };
    if (!noUsage) out.usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
});
await new Promise(r => upstream.listen(UP_PORT, '127.0.0.1', r));

// upstream kedua: prove per-key baseURL pool "mix" benar-benar dipakai gateway.
const UP2_PORT = 4102;
const received2 = [];
const upstream2 = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ object: 'list', data: [{ id: 'up2-model' }] }));
  }
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    let parsed = {}; try { parsed = JSON.parse(body); } catch {}
    received2.push({ key: (req.headers.authorization || '').replace('Bearer ', ''), model: parsed.model });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: 'cmpl-up2', object: 'chat.completion', model: parsed.model || 'up2',
      choices: [{ index: 0, message: { role: 'assistant', content: 'dari upstream2' }, finish_reason: 'stop' }],
      servedBy: 'up2', echo: parsed.messages,
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }
    }));
  });
});
await new Promise(r => upstream2.listen(UP2_PORT, '127.0.0.1', r));

// ---------- seed sandbox configs ----------
const OPENCODE = SB + '/xdg/opencode/opencode.json';
fs.writeFileSync(OPENCODE, JSON.stringify({
  $schema: 'https://opencode.ai/config.json',
  model: '9router/keep-me',
  provider: { 'inferway-1': { npm: '@ai-sdk/openai-compatible', name: 'Inferway 1', options: { baseURL: 'https://api.inferway.ai/v1', apiKey: 'sk-old' }, models: { m1: { name: 'm1' } } } },
  agent: { build: { model: 'keep/this' } }
}, null, 2));

const POOLS = SB + '/pools.json';
const SETTINGS = SB + '/settings.json';
const USAGE = SB + '/usage.jsonl';
fs.writeFileSync(POOLS, JSON.stringify({ pools: {} }));
// Format lama: hanya apiToken — harus otomatis migrasi ke tokens.default.
const LEGACY_TOKEN = 'ir-' + 'a'.repeat(48);
fs.writeFileSync(SETTINGS, JSON.stringify({ apiToken: LEGACY_TOKEN }, null, 2));

const log = [];
const app = spawn(process.execPath, ['server.js'], {
  cwd: PROJ,
  env: {
    ...process.env,
    HOME: SB + '/home',
    XDG_CONFIG_HOME: SB + '/xdg',
    PATH: SB + '/bin',
    PORT: String(APP_PORT),
    POOLS_PATH: POOLS,
    SETTINGS_PATH: SETTINGS,
    USAGE_PATH: USAGE,
    // Jangan memicu tray desktop nyata selama suite test.
    KYKLOO_NO_TRAY: '1',
    // Timeout per-attempt pendek supaya skenario upstream menggantung cepat diuji.
    ATTEMPT_TIMEOUT_MS: '800',
    // key-health diuji terpisah di test-prod (instance H) supaya round berkala
    // tidak mengacaukan asersi cooldown di suite ini.
    KEY_HEALTH_ENABLED: 'false',
    // Jangan memicu pengecekan update GitHub selama suite test.
    UPDATE_CHECK_ENABLED: 'false',
    KYKLOO_PID_FILE: SB + '/kykloo.pid'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
app.stdout.on('data', d => log.push(String(d)));
app.stderr.on('data', d => log.push('ERR ' + String(d)));

async function waitUp() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE + '/api/cli-info'); if (r.ok) return; } catch {}
    await sleep(150);
  }
  throw new Error('server did not start: ' + log.join(''));
}
await waitUp();
// Guard: proses child mati (mis. port 3999 sudah dipakai proses lama) → gagal eksplisit.
// Tanpa ini, waitUp bisa dipuaskan server yatim dan test diam-diam berjalan di instance salah.
if (app.exitCode !== null) throw new Error('server test gagal start (exit ' + app.exitCode + '): ' + log.join(''));

async function api(p, method = 'GET', body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null; const text = await res.text();
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
async function chat(model, token, extra = {}) {
  const res = await fetch(BASE + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], ...extra })
  });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text, headers: res.headers };
}
const readPools = () => JSON.parse(fs.readFileSync(POOLS, 'utf8'));
const UP = `http://127.0.0.1:${UP_PORT}/v1`;

// ===== T1: token & auth (migrasi settings lama + token per CLI) =====
const info = await api('/api/cli-info');
const token = info.data.token;
const kiloToken = info.data.tokens && info.data.tokens.kilo;
const opencodeToken = info.data.tokens && info.data.tokens.opencode;
check('cli-info token generated ir-<hex>', /^ir-[0-9a-f]{48}$/.test(token || ''), token);
check('migrasi: apiToken lama jadi tokens.default', token === LEGACY_TOKEN && info.data.tokens.default === LEGACY_TOKEN, token);
check('token per CLI kilo & opencode dibuat unik', /^ir-[0-9a-f]{48}$/.test(kiloToken || '') && /^ir-[0-9a-f]{48}$/.test(opencodeToken || '') && new Set([token, kiloToken, opencodeToken]).size === 3, JSON.stringify(info.data.tokens));
const settingsFile = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
check('settings.json: tokens map + apiToken cermin default', settingsFile.tokens.default === token && settingsFile.tokens.kilo === kiloToken && settingsFile.tokens.opencode === opencodeToken && settingsFile.apiToken === token, JSON.stringify(settingsFile));
check('cli-info endpoint', info.data.endpoint === `${BASE}/v1`, info.data.endpoint);
check('token kilo diterima /v1/models', (await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + kiloToken } })).status === 200);
check('token opencode via x-api-key diterima', (await fetch(BASE + '/v1/models', { headers: { 'x-api-key': opencodeToken } })).status === 200);
check('/v1/models tanpa token -> 401', (await fetch(BASE + '/v1/models')).status === 401);
check('/v1/chat tanpa token -> 401', (await fetch(BASE + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status === 401);
const modelsNoAuth = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer salah' } });
check('token salah -> 401', modelsNoAuth.status === 401);
const modelsX = await fetch(BASE + '/v1/models', { headers: { 'x-api-key': token } });
check('x-api-key diterima', modelsX.status === 200);
const badJson = await fetch(BASE + '/api/pools', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: '{bad' });
const badJsonBody = await badJson.json();
check('JSON rusak -> 400 JSON', badJson.status === 400 && badJsonBody.error);
check('/api JSON rusak -> error string (bukan objek)', typeof badJsonBody.error === 'string', JSON.stringify(badJsonBody));
const badGwJson = await fetch(BASE + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: '{bad' });
const badGwBody = await badGwJson.json();
check('/v1 JSON rusak -> 400 bentuk error OpenAI', badGwJson.status === 400 && badGwBody.error && typeof badGwBody.error === 'object' && badGwBody.error.message === 'JSON permintaan tidak valid' && badGwBody.error.type === 'invalid_request_error', JSON.stringify(badGwBody));
// origin guard management API
const crossOrigin = await fetch(BASE + '/api/pools', { headers: { Origin: 'http://evil.example' } });
const crossSite = await fetch(BASE + '/api/pools', { headers: { 'sec-fetch-site': 'cross-site' } });
const sameOrigin = await fetch(BASE + '/api/pools', { headers: { Origin: BASE } });
check('Origin lintas-situs ke /api -> 403', crossOrigin.status === 403 && (await crossOrigin.json()).error === 'origin tidak diizinkan', String(crossOrigin.status));
check('sec-fetch-site cross-site ke /api -> 403', crossSite.status === 403, String(crossSite.status));
check('Origin sama dengan host -> 200', sameOrigin.status === 200, String(sameOrigin.status));

// ===== T2: pools CRUD =====
const mkPool = (name, keys, extra = {}) => api('/api/pools', 'POST', { name, baseURL: UP, keys, ...extra });
let r = await mkPool('p1', ['A', 'B', 'C']);
check('POST /api/pools p1', r.status === 200 && r.data.pool.keys.length === 3, JSON.stringify(r.data));
r = await mkPool('p1', ['X']);
check('POST pool duplikat -> 409', r.status === 409);
r = await mkPool('badurl', ['X'], { baseURL: 'ftp://x' });
check('POST pool URL invalid -> 400', r.status === 400);
r = await mkPool('dupkeys', ['X', 'X']);
check('POST pool key duplikat -> 400', r.status === 400);
r = await mkPool('alias-model', ['A'], { model: 'upstream-real-model' });
check('POST pool dengan model upstream', r.status === 200 && r.data.pool.model === 'upstream-real-model');
await api('/api/pools/alias-model', 'PUT', { baseURL: UP, model: 'upstream-real-model-2' });
check('PUT /api/pools/:name ubah model', readPools().pools['alias-model'].model === 'upstream-real-model-2');

// ===== T3: /v1/models =====
let mr = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + token } });
let mj = await mr.json();
check('/v1/models hanya berisi pool (2)', mr.status === 200 && mj.data.length === 2 && mj.data.find(m => m.id === 'p1'), JSON.stringify(mj));

// ===== T4: round robin =====
const seq = [];
for (let i = 0; i < 6; i++) { const c = await chat('p1', token); seq.push(c.data && c.data.servedBy); }
check('round robin 6 req -> A B C A B C', seq.join(' ') === 'A B C A B C', seq.join(' '));
check('used p1 = 2,2,2', readPools().pools.p1.keys.map(k => k.used).join(',') === '2,2,2', JSON.stringify(readPools().pools.p1.keys.map(k => k.used)));

// ===== T5: 429 failover + Retry-After =====
r = await mkPool('p2', ['keyRate', 'G1', 'G2']);
let c1 = await chat('p2', token);
check('keyRate 429 -> failover 200 via G1', c1.status === 200 && c1.data.servedBy === 'G1', c1.text);
const cd = readPools().pools.p2.keys[0].cooldownUntil - Date.now();
check('Retry-After: 5 dihormati (~5000ms)', cd > 3500 && cd <= 5000, String(cd));
check('lastError keyRate tersimpan', /rate limited/.test(readPools().pools.p2.keys[0].lastError));
let c2 = await chat('p2', token);
check('req berikut loncat keyRate -> G2', c2.data.servedBy === 'G2', c2.text);
let c3 = await chat('p2', token);
check('req berikut -> G1 (cursor asli, bukan filtered)', c3.data.servedBy === 'G1', c3.text);

// ===== T6: 403 cooldown default 60s =====
await mkPool('p3', ['keyFail', 'H1', 'H2']);
let d1 = await chat('p3', token);
check('403 -> failover H1', d1.status === 200 && d1.data.servedBy === 'H1', d1.text);
const cd3 = readPools().pools.p3.keys[0].cooldownUntil - Date.now();
check('403 cooldown default ~60s', cd3 > 55000 && cd3 <= 60000, String(cd3));

// ===== T7: 5xx failover + cooldown default, seketika (tanpa sleep) =====
await mkPool('p4', ['key500', 'OK1']);
const t7 = Date.now();
let e1 = await chat('p4', token);
const t7ms = Date.now() - t7;
check('500 -> failover OK1', e1.status === 200 && e1.data.servedBy === 'OK1', e1.text);
const cd4 = readPools().pools.p4.keys[0].cooldownUntil - Date.now();
check('500 cooldown default ~60s', cd4 > 55000 && cd4 <= 60000, String(cd4));
check('500 failover seketika (<1500ms)', t7ms < 1500, String(t7ms));
check('lastError 500 tercatat', /boom/.test(readPools().pools.p4.keys[0].lastError));

// ===== T8: 10 paralel used = 10 =====
await mkPool('p5', ['P1', 'P2']);
const conc = await Promise.all(Array.from({ length: 10 }, () => chat('p5', token)));
check('10 paralel semua 200', conc.every(c => c.status === 200));
const used5 = readPools().pools.p5.keys.map(k => k.used);
check('10 paralel used total = 10', used5.reduce((a, b) => a + b, 0) === 10, used5.join(','));

// ===== T9: model remap =====
received.length = 0;
let f1 = await chat('alias-model', token);
check('remap model -> upstream-real-model-2', f1.status === 200 && received[0] && received[0].model === 'upstream-real-model-2', received[0] && received[0].model);

// ===== T10: streaming =====
await mkPool('p6', ['S1']);
received.length = 0;
const t0 = Date.now();
const first = await new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: APP_PORT, path: '/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token } }, res => {
    let buf = '', firstMs = null;
    res.on('data', d => { if (firstMs === null) firstMs = Date.now() - t0; buf += d; });
    res.on('end', () => resolve({ ms: firstMs, totalMs: Date.now() - t0, status: res.statusCode, ct: res.headers['content-type'], buf }));
    res.on('error', reject);
  });
  req.on('error', reject);
  req.end(JSON.stringify({ model: 'p6', stream: true, stream_options: { include_usage: false }, messages: [{ role: 'user', content: 'hi' }] }));
});
check('stream chunk pertama < 800ms', first.ms < 800, 'ms=' + first.ms + ' ct=' + first.ct);
check('stream content-type SSE', /text\/event-stream/.test(first.ct || ''), first.ct);
check('stream used tercatat', readPools().pools.p6.keys[0].used === 1);
check('gateway inject stream_options.include_usage=true', received[0] && received[0].body.stream_options && received[0].body.stream_options.include_usage === true, JSON.stringify(received[0] && received[0].body));
check('stream SSE diteruskan utuh ke klien', /"content":"halo "/.test(first.buf) && /\[DONE\]/.test(first.buf) && /"total_tokens":26/.test(first.buf), first.buf.slice(0, 200));

// ===== T11: semua cooling -> 429 + Retry-After =====
await mkPool('p7', ['keyFail']);
const g1 = await chat('p7', token);
const g2 = await chat('p7', token);
check('semua key gagal 403 -> 429 all cooling', g2.status === 429 && g2.headers.get('retry-after') !== null, g2.status + ' ' + g2.text);
check('Retry-After detik valid', Number(g2.headers.get('retry-after')) > 0, g2.headers.get('retry-after'));

// ===== T12: pool tanpa key / model tak dikenal / 400 diteruskan =====
await mkPool('p8', []);
const h1 = await chat('p8', token);
check('pool tanpa key -> 502 pesan jelas', h1.status === 502 && /belum punya API key/.test(h1.data.error.message), h1.text);
const h2 = await chat('tidak-ada', token);
check('model tak dikenal -> 404', h2.status === 404 && h2.data.error.code === 'model_not_found', h2.text);
const h3 = await chat('p1', token, { messages: [{ role: 'user', content: 'badreq' }] });
check('400 upstream diteruskan apa adanya', h3.status === 400 && /bad request from upstream/.test(h3.text), h3.status + ' ' + h3.text);

// ===== T13: key management =====
r = await api('/api/pools/p1/keys', 'POST', { key: 'D' });
check('POST tambah key', r.status === 200 && readPools().pools.p1.keys.length === 4, JSON.stringify(r.data && r.data.error));
r = await api('/api/pools/p1/keys', 'POST', { key: 'D' });
check('tambah key duplikat -> 409', r.status === 409);
r = await api('/api/pools/p1/keys/3', 'DELETE');
check('DELETE key by index', r.status === 200 && readPools().pools.p1.keys.length === 3 && !readPools().pools.p1.keys.find(k => k.value === 'D'));
r = await api('/api/pools/p1/keys/99', 'DELETE');
check('DELETE index invalid -> 404', r.status === 404);
r = await api('/api/pools/p1/keys', 'PUT', { keys: ['A', 'B', 'C', 'NEW1'] });
const pk = readPools().pools.p1.keys;
check('PUT keys preserve status key lama', r.status === 200 && pk.length === 4 && pk[0].used === 2 && pk[3].used === 0, JSON.stringify(pk.map(k => [k.value, k.used])));
r = await api('/api/pools/p1/keys/0/reset', 'POST');
check('reset key -> used/cooldown/lastError nol', readPools().pools.p1.keys[0].used === 0);

// ===== T14: test key + fetch-models =====
r = await api('/api/pools/p3/test', 'POST', {});
const tKeyFail = r.data.results && r.data.results.find(x => x.index === 0);
const tH1 = r.data.results && r.data.results.find(x => x.index === 1);
check('test key: keyFail gagal 403', tKeyFail && tKeyFail.ok === false && tKeyFail.status === 403, JSON.stringify(tKeyFail));
check('test key: H1 ok + models', tH1 && tH1.ok === true && tH1.models.includes('up-model-a'), JSON.stringify(tH1));
check('test key ok membersihkan cooldown', readPools().pools.p3.keys[1].cooldownUntil === 0 && readPools().pools.p3.keys[1].lastTestedAt > 0);
r = await api('/api/fetch-models', 'POST', { baseURL: UP, apiKey: 'A' });
check('fetch-models -> daftar model', r.status === 200 && r.data.models.join(',') === 'up-model-a,up-model-b', JSON.stringify(r.data));
r = await api('/api/fetch-models', 'POST', { baseURL: UP, keys: ['badkey', 'A'] });
check('fetch-models keys array: key pertama 401 -> coba key kedua', r.status === 200 && r.data.models.length === 2, JSON.stringify(r.data));
r = await api('/api/fetch-models', 'POST', { baseURL: UP, apiKey: 'badkey' });
check('fetch-models key salah -> 502 pesan', r.status === 502 && /bad key/.test(r.data.error), JSON.stringify(r.data));

// HTTP 200 tapi body berisi error/suspended → test key HARUS gagal (bukan OK palsu).
r = await api('/api/pools', 'POST', { name: 'p-bodyerr', baseURL: UP, keys: ['suspended200', 'bodyerr200'] });
check('pool p-bodyerr dibuat', r.status === 200, JSON.stringify(r.data && r.data.error));
r = await api('/api/pools/p-bodyerr/test', 'POST', {});
const beSus = (r.data.results || []).find(x => x.index === 0);
const beQuota = (r.data.results || []).find(x => x.index === 1);
check('test key: HTTP 200 body suspended -> gagal + code', beSus && beSus.ok === false && beSus.status === 200 && beSus.code === 'suspended', JSON.stringify(beSus));
check('test key: HTTP 200 success:false -> gagal + code', beQuota && beQuota.ok === false && beQuota.status === 200 && beQuota.code === 'insufficient_quota', JSON.stringify(beQuota));
const beKeys = readPools().pools['p-bodyerr'].keys;
check('lastErrorCode tersimpan di key', beKeys[0].lastErrorCode === 'suspended' && beKeys[1].lastErrorCode === 'insufficient_quota', JSON.stringify(beKeys.map(k => k.lastErrorCode)));

// ===== T15: providers CRUD (sandbox opencode.json) =====
r = await api('/api/providers');
check('GET providers', r.status === 200 && r.data.providers.length === 1 && r.data.providers[0].id === 'inferway-1');
check('GET providers: raw apiKey tidak dikirim + masked + hasApiKey', !JSON.stringify(r.data).includes('sk-old') && r.data.providers[0].apiKey === undefined && r.data.providers[0].hasApiKey === true && r.data.providers[0].apiKeyMasked === '••••••', JSON.stringify(r.data.providers[0]));
r = await api('/api/providers/inferway-1/key');
check('GET /api/providers/:id/key reveal eksplisit', r.status === 200 && r.data.apiKey === 'sk-old', JSON.stringify(r.data));
r = await api('/api/providers/nope/key');
check('reveal provider tak ada -> 404', r.status === 404);
r = await api('/api/providers/inferway-1', 'PUT', { name: 'Inferway 1', baseURL: 'https://api.inferway.ai/v1', apiKey: '' });
const ocKeep = JSON.parse(fs.readFileSync(OPENCODE, 'utf8'));
check('PUT provider apiKey kosong mempertahankan key lama', r.status === 200 && ocKeep.provider['inferway-1'].options.apiKey === 'sk-old', JSON.stringify({ s: r.status, k: ocKeep.provider['inferway-1'].options.apiKey }));
r = await api('/api/providers/inferway-1', 'PUT', { name: '' });
check('PUT provider nama kosong -> 400', r.status === 400 && /Nama provider wajib/.test(r.data.error || ''), JSON.stringify(r.data));
r = await api('/api/providers', 'POST', { name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-ds', model: 'deepseek-chat' });
const newId = r.data.id;
check('POST provider -> inferway-2 (tanpa bentrok)', r.status === 200 && newId === 'inferway-2', JSON.stringify(r.data));
r = await api('/api/providers/' + newId, 'PUT', { name: 'DeepSeek 2', baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-ds2' });
let oc = JSON.parse(fs.readFileSync(OPENCODE, 'utf8'));
check('PUT provider update', oc.provider['inferway-2'].name === 'DeepSeek 2' && oc.provider['inferway-2'].options.apiKey === 'sk-ds2');
r = await api('/api/providers/' + newId, 'DELETE');
oc = JSON.parse(fs.readFileSync(OPENCODE, 'utf8'));
check('DELETE provider, model & agent utuh', !oc.provider['inferway-2'] && oc.model === '9router/keep-me' && oc.agent.build.model === 'keep/this');
check('backup .bak provider dibuat', fs.existsSync(OPENCODE + '.bak'));
const backupNames = fs.readdirSync(SB + '/xdg/opencode');
check('backup bertimestamp .bak-YYYYMMDD-HHMMSS dibuat', backupNames.some(n => /^opencode\.json\.bak-\d{8}-\d{6}(-\d+)?$/.test(n)), backupNames.join(','));
r = await api('/api/providers/nope', 'PUT', { name: 'x' });
check('PUT provider tak ada -> 404', r.status === 404);

// ===== T16: connect / disconnect Kilo + OpenCode =====
r = await api('/api/connect/kilo', 'POST');
check('connect kilo 200', r.status === 200 && r.data.path === SB + '/xdg/kilo/kilo.json', JSON.stringify(r.data));
let kilo = JSON.parse(fs.readFileSync(SB + '/xdg/kilo/kilo.json', 'utf8'));
const kp = kilo.provider['kykloo-router'];
check('kilo provider entry benar (token kilo)', kp && kp.npm === '@ai-sdk/openai-compatible' && kp.options.baseURL === `${BASE}/v1` && kp.options.apiKey === kiloToken && kp.models['p1'] && kp.models['alias-model'], JSON.stringify(kp));
r = await api('/api/connect/opencode', 'POST');
oc = JSON.parse(fs.readFileSync(OPENCODE, 'utf8'));
const op = oc.provider['kykloo-router'];
check('opencode connect merge + model lama utuh (token opencode)', op && op.options.apiKey === opencodeToken && oc.model === '9router/keep-me' && oc.provider['inferway-1'], JSON.stringify({ model: oc.model, apiKey: op && op.options && op.options.apiKey }));
check('opencode .bak berisi config sebelumnya (tanpa router)', !JSON.parse(fs.readFileSync(OPENCODE + '.bak', 'utf8')).provider['kykloo-router']);
r = await api('/api/cli-info');
check('cli-info targets connected', r.data.targets.kilo.connected && r.data.targets.opencode.connected && !r.data.targets.opencode.stale && r.data.targets.opencode.exists, JSON.stringify(r.data.targets));
// Pool baru langsung tersinkronkan ke kedua CLI yang sudah terhubung.
await mkPool('p-new', ['Z']);
for (const file of [OPENCODE, SB + '/xdg/kilo/kilo.json']) {
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  check('model pool baru otomatis ditulis ke ' + path.basename(file), !!cfg.provider['kykloo-router'].models['p-new']);
}
r = await api('/api/cli-info');
check('cli-info: model baru tersinkron untuk kedua CLI', ['kilo','opencode'].every(id => r.data.targets[id].connected && !r.data.targets[id].stale));
r = await api('/api/clients');
const kiloDet = r.data.clients.find(c => c.id === 'kilo');
check('clients: Kilo terhubung dan tidak stale setelah pool baru', kiloDet?.connected && !kiloDet.stale);
r = await api('/api/connect/opencode', 'DELETE');
oc = JSON.parse(fs.readFileSync(OPENCODE, 'utf8'));
check('disconnect opencode hapus provider saja', !oc.provider['kykloo-router'] && oc.provider['inferway-1'] && oc.model === '9router/keep-me');
r = await api('/api/connect/kilo', 'DELETE');
kilo = JSON.parse(fs.readFileSync(SB + '/xdg/kilo/kilo.json', 'utf8'));
check('disconnect kilo hapus provider, file tetap ada', !kilo.provider['kykloo-router'] && typeof kilo.provider === 'object');
r = await api('/api/connect/nope', 'POST');
check('connect target invalid -> 404', r.status === 404);
// legacy kilo/opencode.json fallback
fs.rmSync(SB + '/xdg/kilo/kilo.json', { force: true });
fs.writeFileSync(SB + '/xdg/kilo/opencode.json', JSON.stringify({ $schema: 'x', provider: {} }));
r = await api('/api/connect/kilo', 'POST');
check('kilo legacy opencode.json dipakai kalau kilo.json tak ada', r.data.path === SB + '/xdg/kilo/opencode.json' && JSON.parse(fs.readFileSync(SB + '/xdg/kilo/opencode.json', 'utf8')).provider['kykloo-router'], r.data.path);

// ===== T17: rotate token (default lalu per-CLI) =====
const tokensBeforeInvalid = JSON.stringify((await api('/api/cli-info')).data.tokens);
r = await api('/api/settings/token', 'POST', { client: 'evil;rm' });
check('rotate client format invalid -> 400', r.status === 400 && r.data.error === 'client tidak valid', JSON.stringify(r.data));
r = await api('/api/settings/token', 'POST', { client: 'randomcli' });
check('rotate client tak dikenal -> 400', r.status === 400 && /client tidak dikenal/.test(r.data.error || ''), JSON.stringify(r.data));
check('rotate client invalid tidak mengubah tokens', JSON.stringify((await api('/api/cli-info')).data.tokens) === tokensBeforeInvalid);
r = await api('/api/settings/token', 'POST');
const newToken = r.data.token;
check('rotate default: token baru beda', newToken && newToken !== token && r.data.client === 'default', JSON.stringify(r.data));
const oldAuth = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + token } });
const newAuth = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + newToken } });
const kiloStill = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + kiloToken } });
check('default rotate: token lama 401, baru 200, token kilo tetap 200', oldAuth.status === 401 && newAuth.status === 200 && kiloStill.status === 200, [oldAuth.status, newAuth.status, kiloStill.status].join('/'));
r = await api('/api/cli-info');
check('default rotate tidak bikin kilo stale', r.data.targets.kilo.connected && r.data.targets.kilo.stale === false, JSON.stringify(r.data.targets.kilo));
check('apiToken cermin default baru', JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).apiToken === newToken);

r = await api('/api/settings/token', 'POST', { client: 'kilo' });
const newKiloToken = r.data.token;
check('rotate kilo: token baru beda, client kilo', r.data.client === 'kilo' && newKiloToken && newKiloToken !== kiloToken, JSON.stringify(r.data));
const oldKilo = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + kiloToken } });
const newKilo = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + newKiloToken } });
const ocStill = await fetch(BASE + '/v1/models', { headers: { 'x-api-key': opencodeToken } });
check('kilo rotate: lama 401, baru 200, opencode tetap 200', oldKilo.status === 401 && newKilo.status === 200 && ocStill.status === 200, [oldKilo.status, newKilo.status, ocStill.status].join('/'));
r = await api('/api/cli-info');
check('token Kilo tersinkron tanpa reconnect', r.data.targets.kilo.connected && !r.data.targets.kilo.stale &&
  JSON.parse(fs.readFileSync(r.data.targets.kilo.path, 'utf8')).provider['kykloo-router'].options.apiKey === newKiloToken);
check('cli-info targets kini bawa token per target', r.data.targets.kilo.token === newKiloToken && r.data.targets.opencode.token === opencodeToken && r.data.token === newToken, JSON.stringify({ k: r.data.targets.kilo.token, o: r.data.targets.opencode.token }));

// ===== T18: pool GET + delete =====
r = await api('/api/pools');
check('GET /api/pools mengembalikan semua pool', r.status === 200 && r.data.pools.p1 && r.data.pools['p-new']);
r = await api('/api/pools/p-new', 'DELETE');
check('DELETE pool', r.status === 200 && !readPools().pools['p-new']);

// ===== T19: usage log, atribusi per CLI, stats, clients =====
function usageLines() {
  if (!fs.existsSync(USAGE)) return [];
  return fs.readFileSync(USAGE, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}
const pre = usageLines();
check('usage: 28 baris sebelum T19', pre.length === 28, 'lines=' + pre.length);
const requiredFields = ['time', 'pool', 'keyIndex', 'client', 'attempts', 'failovers', 'cooling', 'status', 'ok', 'latencyMs', 'ttftMs', 'prompt_tokens', 'completion_tokens', 'total_tokens', 'source', 'model', 'stream', 'error'];
const missingField = pre.find(e => requiredFields.find(f => !(f in e)));
check('usage: semua field wajib ada', !missingField, missingField && JSON.stringify(Object.keys(missingField)));
check('usage: semua request lama client=default', pre.every(e => e.client === 'default'));
const pFail = pre.filter(e => e.failovers > 0);
check('usage: failover & cooling tercatat', pFail.length >= 4 && pre.some(e => e.cooling > 0) && pre.some(e => e.status === 429 && e.ok === false), 'failover=' + pFail.length);

// 1. atribusi kilo (Bearer)
const uk = await chat('p1', newKiloToken);
check('usage: request token kilo -> 200', uk.status === 200);
// 2. atribusi opencode (x-api-key)
const uoRes = await fetch(BASE + '/v1/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-api-key': opencodeToken },
  body: JSON.stringify({ model: 'p1', messages: [{ role: 'user', content: 'hi' }] })
});
check('usage: request token opencode via x-api-key -> 200', uoRes.status === 200);
// 3. upstream tanpa usage -> estimasi
const nousageMsgs = [{ role: 'user', content: 'nousage' }];
const un = await chat('p1', newToken, { messages: nousageMsgs });
check('usage: nousage 200', un.status === 200, un.text);
// 4. stream p6 dengan usage upstream
const us = await new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: APP_PORT, path: '/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + newToken } }, res => {
    let buf = '';
    res.on('data', d => { buf += d; });
    res.on('end', () => resolve({ status: res.statusCode, buf }));
    res.on('error', reject);
  });
  req.on('error', reject);
  req.end(JSON.stringify({ model: 'p6', stream: true, messages: [{ role: 'user', content: 'hi' }] }));
});
check('usage: stream p6 selesai 200 + [DONE]', us.status === 200 && /\[DONE\]/.test(us.buf), us.buf.slice(-60));
// 5. stream tanpa usage upstream -> estimasi dari delta
const usn = await new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: APP_PORT, path: '/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + newToken } }, res => {
    let buf = '';
    res.on('data', d => { buf += d; });
    res.on('end', () => resolve({ status: res.statusCode, buf }));
    res.on('error', reject);
  });
  req.on('error', reject);
  req.end(JSON.stringify({ model: 'p6', stream: true, messages: [{ role: 'user', content: 'streamnousage' }] }));
});
check('usage: stream tanpa usage selesai 200', usn.status === 200 && /"content":"mock"/.test(usn.buf), usn.buf.slice(-120));
// 6. stream diputus klien di tengah
await new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: APP_PORT, path: '/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + newToken } }, res => {
    let got = false;
    res.on('data', () => { if (!got) { got = true; setTimeout(() => { res.destroy(); req.destroy(); resolve(); }, 60); } });
    res.on('error', () => {});
  });
  req.on('error', () => { resolve(); });
  req.end(JSON.stringify({ model: 'p6', stream: true, messages: [{ role: 'user', content: 'abortme' }] }));
});
await sleep(350);

const all = usageLines();
check('usage: total 34 baris setelah T19', all.length === 34, 'lines=' + all.length);
const [kLine, oLine, nLine, sLine, snLine, abLine] = all.slice(28);
check('usage: kilo line client=kilo + upstream 11/7/18', kLine && kLine.client === 'kilo' && kLine.ok === true && kLine.pool === 'p1' && kLine.source === 'upstream' && kLine.prompt_tokens === 11 && kLine.completion_tokens === 7 && kLine.total_tokens === 18, JSON.stringify(kLine));
check('usage: opencode line client=opencode', oLine && oLine.client === 'opencode' && oLine.ok === true && oLine.pool === 'p1', JSON.stringify(oLine));
const estPrompt = Math.ceil(JSON.stringify(nousageMsgs).length / 4);
const estComp = Math.ceil('halo dari mock'.length / 4);
check('usage: nousage -> estimated, prompt/completion/total dihitung', nLine && nLine.source === 'estimated' && nLine.prompt_tokens === estPrompt && nLine.completion_tokens === estComp && nLine.total_tokens === estPrompt + estComp, JSON.stringify({ got: nLine, estPrompt, estComp }));
check('usage: stream p6 upstream 20/6/26, stream=true, ttft terisi', sLine && sLine.source === 'upstream' && sLine.stream === true && sLine.ok === true && sLine.prompt_tokens === 20 && sLine.completion_tokens === 6 && sLine.total_tokens === 26 && Number(sLine.ttftMs) >= 0 && sLine.model === 'mock-stream-model', JSON.stringify(sLine));
check('usage: stream tanpa usage -> estimated completion 4', snLine && snLine.source === 'estimated' && snLine.stream === true && snLine.ok === true && snLine.completion_tokens === 4 && snLine.prompt_tokens === Math.ceil(JSON.stringify([{ role: 'user', content: 'streamnousage' }]).length / 4), JSON.stringify(snLine));
check('usage: stream diputus -> ok=false, status 200, error memutus stream', abLine && abLine.ok === false && abLine.status === 200 && abLine.stream === true && /memutus stream/.test(abLine.error || ''), JSON.stringify(abLine));

// stats
r = await api('/api/stats?range=today');
const st = r.data;
const totals = all.reduce((acc, e) => {
  acc.requests++; if (!e.ok) acc.errors++; acc.prompt += e.prompt_tokens; acc.completion += e.completion_tokens; acc.total += e.total_tokens;
  acc.failovers += e.failovers || 0; acc.cooling += e.cooling || 0;
  if (e.source === 'estimated') acc.est++; if (e.source === 'upstream') acc.up++;
  return acc;
}, { requests: 0, errors: 0, prompt: 0, completion: 0, total: 0, failovers: 0, cooling: 0, est: 0, up: 0 });
check('stats today: totals cocok dengan usage.jsonl', r.status === 200 && st.range === 'today' && st.totals.requests === totals.requests && st.totals.errors === totals.errors && st.totals.ok === totals.requests - totals.errors && st.totals.prompt_tokens === totals.prompt && st.totals.completion_tokens === totals.completion && st.totals.total_tokens === totals.total, JSON.stringify({ got: st.totals, totals }));
check('stats today: estimated/upstream/failovers/cooling cocok', st.totals.estimated_requests === totals.est && st.totals.upstream_requests === totals.up && st.totals.failovers === totals.failovers && st.totals.cooling === totals.cooling && st.totals.failovers > 0 && st.totals.cooling > 0, JSON.stringify(st.totals));
check('stats today: avg latency/ttft + error_rate terisi', st.totals.avg_latency_ms >= 0 && st.totals.avg_ttft_ms > 0 && st.totals.error_rate > 0 && st.totals.error_rate === Math.round((totals.errors / totals.requests) * 1000) / 10, JSON.stringify({ lat: st.totals.avg_latency_ms, ttft: st.totals.avg_ttft_ms, er: st.totals.error_rate }));
const clientNames = new Set(st.byClient.map(c => c.client));
check('stats: byClient memuat default, kilo, opencode', ['default', 'kilo', 'opencode'].every(c => clientNames.has(c)) && st.totals.clients >= 3, JSON.stringify([...clientNames]));
check('stats: byClient kilo = 1 req 18 token, opencode = 1 req', st.byClient.find(c => c.client === 'kilo').requests === 1 && st.byClient.find(c => c.client === 'kilo').total_tokens === 18 && st.byClient.find(c => c.client === 'opencode').requests === 1, JSON.stringify(st.byClient.map(c => [c.client, c.requests, c.total_tokens])));
check('stats: byPool memuat p1/p2/... dan jumlah token cocok', st.byPool.length >= 6 && st.byPool.reduce((a, p) => a + p.requests, 0) === totals.requests && st.byPool.reduce((a, p) => a + p.total_tokens, 0) === totals.total, 'pools=' + st.byPool.length);
const bucketReq = st.buckets.reduce((a, b) => a + b.requests, 0);
const bucketTok = st.buckets.reduce((a, b) => a + b.total_tokens, 0);
check('stats today: buckets hourly, total request & token sama', st.buckets.length >= 1 && bucketReq === totals.requests && bucketTok === totals.total && st.buckets.every(b => typeof b.avg_latency_ms === 'number'), JSON.stringify({ n: st.buckets.length, bucketReq, bucketTok }));
check('stats: recent 30, terbaru dulu, max 30', st.recent.length === 30 && st.recent[0].time >= st.recent[29].time && st.recent[0].pool === 'p6', JSON.stringify(st.recent[0]));
check('stats: recent memuat stream + estimated + error abort', st.recent.some(e => e.stream && e.ok) && st.recent.some(e => e.source === 'estimated') && st.recent.some(e => !e.ok), 'ok');

r = await api('/api/stats?range=bogus');
check('stats range invalid -> fallback today', r.status === 200 && r.data.range === 'today');
r = await api('/api/stats?range=24h');
check('stats 24h: hourly bucket + totals sama', r.data.range === '24h' && r.data.buckets.length >= 1 && r.data.buckets.length <= 25 && r.data.totals.requests === totals.requests, 'buckets=' + r.data.buckets.length);
r = await api('/api/stats?range=7d');
check('stats 7d: daily bucket + totals sama', r.data.range === '7d' && r.data.buckets.length >= 1 && r.data.buckets.length <= 8 && r.data.totals.requests === totals.requests && r.data.buckets.reduce((a, b) => a + b.requests, 0) === totals.requests, 'buckets=' + r.data.buckets.length);
r = await api('/api/stats?range=all');
check('stats all: daily, totals sama', r.data.range === 'all' && r.data.totals.requests === totals.requests && r.data.buckets.length >= 1 && r.data.buckets.length <= 370, 'buckets=' + r.data.buckets.length);

// ===== T19b: stream selesai tanpa [DONE] -> tercatat error =====
const nodone = await new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: APP_PORT, path: '/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + newToken } }, res => {
    let buf = '';
    res.on('data', d => { buf += d; });
    res.on('end', () => resolve({ status: res.statusCode, buf }));
    res.on('error', reject);
  });
  req.on('error', reject);
  req.end(JSON.stringify({ model: 'p6', stream: true, stream_options: { include_usage: false }, messages: [{ role: 'user', content: 'streamnodone' }] }));
});
await sleep(120);
const afterNodone = usageLines();
const ndLine = afterNodone[afterNodone.length - 1];
check('stream tanpa [DONE]: respons tetap 200 + konten diteruskan', nodone.status === 200 && /"content":"mock"/.test(nodone.buf) && !/\[DONE\]/.test(nodone.buf), nodone.buf.slice(-80));
check('stream tanpa [DONE]: usage ok=false error "stream selesai tanpa [DONE]"', afterNodone.length === 35 && ndLine && ndLine.ok === false && ndLine.status === 200 && ndLine.stream === true && ndLine.error === 'stream selesai tanpa [DONE]', JSON.stringify(ndLine));
r = await api('/api/stats?range=today');
check('stats: stream tanpa [DONE] dihitung error', r.data.totals.errors === totals.errors + 1 && r.data.recent[0].ok === false && r.data.recent[0].error === 'stream selesai tanpa [DONE]', JSON.stringify(r.data.recent[0]));

// clients detection
r = await api('/api/clients');
check('GET /api/clients 200 + 15 CLI', r.status === 200 && Array.isArray(r.data.clients) && r.data.clients.length === 15 && r.data.summary.total === 15, JSON.stringify(r.data.summary));
const byId = Object.fromEntries(r.data.clients.map(c => [c.id, c]));
check('clients: codex terdeteksi dari binary sandbox', byId.codex && byId.codex.installed === true && byId.codex.binary === SB + '/bin/codex', JSON.stringify(byId.codex));
check('clients: opencode & aider terpasang dari binary', byId.opencode.installed === true && byId.aider.installed === true, JSON.stringify({ o: byId.opencode.installed, a: byId.aider.installed }));
check('clients: opencode connected=false (sudah diputus), kilo connected=true stale=false', byId.opencode.connected === false && byId.kilo.connected === true && byId.kilo.stale === false, JSON.stringify({ o: { c: byId.opencode.connected, s: byId.opencode.stale }, k: { c: byId.kilo.connected, s: byId.kilo.stale } }));
check('clients: supportsConnect hanya opencode & kilo', r.data.clients.filter(c => c.supportsConnect).map(c => c.id).sort().join(',') === 'kilo,opencode');
check('clients: ringkasan + routers shape', r.data.summary.installed >= 3 && r.data.summary.active >= 3 && r.data.endpoint === `${BASE}/v1` && Array.isArray(r.data.routers) && r.data.routers.every(x => typeof x.running === 'boolean' && typeof x.id === 'string' && typeof x.port === 'number'), JSON.stringify({ s: r.data.summary, routers: r.data.routers.map(x => [x.id, x.port, x.running]) }));
check('clients: kandidat router port PROXY_PORT (4000) dikecualikan', !r.data.routers.some(x => x.port === 4000), JSON.stringify(r.data.routers.map(x => [x.id, x.port])));
const scannedAt1 = r.data.scannedAt;
await sleep(30);
r = await api('/api/clients/scan', 'POST');
check('POST /api/clients/scan 200 + scannedAt lebih baru', r.status === 200 && r.data.scannedAt > scannedAt1 && r.data.clients.length === 15, scannedAt1 + ' -> ' + (r.data && r.data.scannedAt));

// ===== T20: PUBLIC_URL / GATEWAY_URL memengaruhi endpointUrl + cli-info =====
async function spawnPub(port, extraEnv) {
  const sb = '/tmp/opencode/iw/pub-' + port;
  fs.rmSync(sb, { recursive: true, force: true });
  fs.mkdirSync(sb, { recursive: true });
  fs.writeFileSync(sb + '/pools.json', JSON.stringify({ pools: {} }));
  const childLogs = [];
  const child = spawn(process.execPath, ['server.js'], {
    cwd: PROJ,
    env: {
      ...process.env, HOME: sb, XDG_CONFIG_HOME: sb + '/xdg', PATH: sb + '/bin',
      KYKLOO_NO_TRAY: '1',
      UPDATE_CHECK_ENABLED: 'false',
      PORT: String(port), POOLS_PATH: sb + '/pools.json', SETTINGS_PATH: sb + '/settings.json', USAGE_PATH: sb + '/usage.jsonl',
      KYKLOO_PID_FILE: sb + '/kykloo.pid',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', d => childLogs.push(String(d)));
  child.stderr.on('data', d => childLogs.push('ERR ' + String(d)));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try { const res = await fetch(base + '/api/cli-info'); if (res.ok) return { child, data: await res.json() }; } catch {}
    await sleep(120);
  }
  child.kill('SIGKILL');
  throw new Error('pub server ' + port + ' tidak start: ' + childLogs.join('').slice(0, 300));
}
{
  const a = await spawnPub(3997, { PUBLIC_URL: 'https://gw.example.com' });
  check('PUBLIC_URL tanpa /v1 -> endpoint += /v1', a.data.endpoint === 'https://gw.example.com/v1', a.data.endpoint);
  a.child.kill('SIGKILL'); await sleep(200);
  const b = await spawnPub(3996, { GATEWAY_URL: 'https://gw2.example.com/v1/' });
  check('GATEWAY_URL dengan /v1 tidak dobel', b.data.endpoint === 'https://gw2.example.com/v1', b.data.endpoint);
  b.child.kill('SIGKILL'); await sleep(200);
  const c = await spawnPub(3995, { HOST: '0.0.0.0' });
  check('HOST 0.0.0.0 -> endpoint tetap 127.0.0.1', c.data.endpoint === 'http://127.0.0.1:3995/v1', c.data.endpoint);
  c.child.kill('SIGKILL'); await sleep(200);
}

// ===== T21: model sources (agent CLI) + pool mix / collab =====
r = await api('/api/sources');
const srcIds = (r.data.sources || []).map(s => s.id);
check('GET /api/sources 200 + 15 sumber', r.status === 200 && Array.isArray(r.data.sources) && r.data.sources.length === 15, 'len=' + (r.data.sources || []).length);
check('sources memuat freebuff/kilo/gemini/opencode/claude/codex/qwen', ['freebuff', 'kilo', 'gemini', 'opencode', 'claude', 'codex', 'qwen'].every(id => srcIds.includes(id)), srcIds.join(','));
const fbSrc = (r.data.sources || []).find(s => s.id === 'freebuff');
check('freebuff defaultModels + defaultBaseURL benar', fbSrc && Array.isArray(fbSrc.defaultModels) && fbSrc.defaultModels.includes('deepseek-v4.1-flash') && fbSrc.defaultBaseURL === 'https://freebuff.llm.pm/v1', JSON.stringify(fbSrc));

r = await api('/api/sources/freebuff/provision', 'POST', {});
check('provision freebuff -> 3 pool dibuat', r.status === 200 && r.data.created.length === 3 && r.data.created.every(c => c.created === true), JSON.stringify(r.data.created));
const fpPools = readPools().pools;
check('provision: pool <sumber>:<model> + source terisi', fpPools['freebuff:deepseek-v4.1-flash'] && fpPools['freebuff:deepseek-v4.1-flash'].source === 'freebuff' && fpPools['freebuff:solar-pro'] && fpPools['freebuff:solar-mini'], JSON.stringify(Object.keys(fpPools).filter(k => k.startsWith('freebuff'))));
r = await api('/api/sources/freebuff/provision', 'POST', {});
check('provision ulang idempoten (created=false)', r.status === 200 && r.data.created.length === 3 && r.data.created.every(c => c.created === false), JSON.stringify(r.data.created));
r = await api('/api/sources/tidak-ada/provision', 'POST', {});
check('provision sumber tak dikenal -> 404', r.status === 404);

r = await api('/api/pools', 'POST', {
  name: 'mix-test', type: 'mix', source: 'collab', baseURL: UP,
  keys: [
    { value: 'A', model: 'm-alpha', baseURL: `http://127.0.0.1:${UP2_PORT}/v1`, source: 'kilo' },
    { value: 'B', model: 'm-beta', baseURL: UP, source: 'freebuff' },
    { value: 'C', model: 'm-gamma', baseURL: UP, source: 'gemini' }
  ]
});
const mixPool = r.data.pool;
check('POST mix pool -> type/source/member fields utuh', r.status === 200 && mixPool.type === 'mix' && mixPool.source === 'collab' && mixPool.keys.length === 3 && mixPool.keys[0].model === 'm-alpha' && mixPool.keys[0].baseURL === `http://127.0.0.1:${UP2_PORT}/v1` && mixPool.keys[0].source === 'kilo', JSON.stringify(mixPool));

const rr = [];
for (let i = 0; i < 3; i++) { const c = await chat('mix-test', newToken); rr.push({ served: c.data && c.data.servedBy, model: c.data && c.data.model }); }
check('mix round-robin: per-key baseURL dipakai (up2,B,C)', rr.map(x => x.served).join(',') === 'up2,B,C', JSON.stringify(rr));
check('mix round-robin: model per member (m-alpha,m-beta,m-gamma)', rr.map(x => x.model).join(',') === 'm-alpha,m-beta,m-gamma', JSON.stringify(rr));

mr = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + newToken } });
mj = await mr.json();
const mixModel = (mj.data || []).find(m => m.id === 'mix-test');
const fbModel = (mj.data || []).find(m => m.id === 'freebuff:deepseek-v4.1-flash');
check('/v1/models owned_by = source (mix + provisioned)', mixModel && mixModel.owned_by === 'collab' && fbModel && fbModel.owned_by === 'freebuff', JSON.stringify({ mix: mixModel && mixModel.owned_by, fb: fbModel && fbModel.owned_by }));

// Pool mix lintas provider TANPA baseURL pool: baseURL hanya di per-key.
r = await api('/api/pools', 'POST', {
  name: 'mix-nobase', type: 'mix',
  keys: [
    { value: 'A', model: 'm-alpha', baseURL: `http://127.0.0.1:${UP2_PORT}/v1` },
    { value: 'B', model: 'm-beta', baseURL: UP }
  ]
});
check('POST mix tanpa baseURL pool diterima', r.status === 200 && r.data.pool.baseURL === '', JSON.stringify(r.data && (r.data.error || r.data.pool)));
r = await api('/api/pools/mix-nobase/test', 'POST', {});
const nb0 = (r.data.results || []).find(x => x.index === 0);
const nb1 = (r.data.results || []).find(x => x.index === 1);
check('test mix tanpa baseURL pool: baseURL per-key dipakai', nb0 && nb0.ok && nb0.models.includes('up2-model') && nb1 && nb1.ok && nb1.models.includes('up-model-a'), JSON.stringify(r.data && r.data.results));
const nbChat = await chat('mix-nobase', newToken);
check('mix tanpa baseURL pool: routing ke member jalan', nbChat.status === 200 && nbChat.data && !!nbChat.data.servedBy, JSON.stringify(nbChat.data));

// baseURL hanya di models[] (key tanpa baseURL) juga diterima + dipakai untuk test.
r = await api('/api/pools', 'POST', {
  name: 'mix-modelbase', type: 'mix', model: 'm-a',
  models: [{ id: 'm-a', model: 'm-a', baseURL: `http://127.0.0.1:${UP2_PORT}/v1` }],
  keys: [{ value: 'A', model: 'm-a' }]
});
check('POST mix baseURL hanya di models[] diterima', r.status === 200 && r.data.pool.baseURL === '', JSON.stringify(r.data && (r.data.error || r.data.pool)));
r = await api('/api/pools/mix-modelbase/test', 'POST', {});
const mb0 = (r.data.results || [])[0];
check('test mix: baseURL dari entri model dipakai', mb0 && mb0.ok && mb0.models.includes('up2-model'), JSON.stringify(mb0));

// ===== T22: split / orchestrator pool (planner -> worker -> merge) =====
r = await api('/api/pools', 'POST', {
  name: 'split-par', type: 'split', source: 'orchestrator', baseURL: UP,
  keys: [
    { value: 'A', model: 'm-alpha', source: 'kilo' },
    { value: 'B', model: 'm-beta', source: 'freebuff' },
    { value: 'C', model: 'm-gamma', source: 'gemini' }
  ],
  split: { strategy: 'parallel', planner: {}, merge: {} }
});
check('POST split pool (parallel) -> type split + split cfg', r.status === 200 && r.data.pool.type === 'split' && r.data.pool.split && r.data.pool.split.strategy === 'parallel', JSON.stringify(r.data.pool && r.data.pool.split));
const sp = await chat('split-par', newToken);
const spContent = sp.data && sp.data.choices && sp.data.choices[0] && sp.data.choices[0].message.content;
check('split parallel: merged content memuat semua label worker', sp.status === 200 && /### kilo/.test(spContent) && /### freebuff/.test(spContent) && /### gemini/.test(spContent) && (spContent.match(/halo dari mock/g) || []).length === 3, String(spContent).slice(0, 140));
{
  const lines = usageLines();
  const last = lines[lines.length - 1];
  check('split parallel: 1 baris usage agregat (total 54, upstream)', last && last.pool === 'split-par' && last.ok === true && last.total_tokens === 54 && last.stream === false && last.source === 'upstream', JSON.stringify(last));
}

r = await api('/api/pools', 'POST', {
  name: 'split-dec', type: 'split', source: 'orchestrator', baseURL: UP,
  keys: [
    { value: 'W1', model: 'm-w1', source: 'kilo' },
    { value: 'W2', model: 'm-w2', source: 'freebuff' }
  ],
  split: { strategy: 'decompose', planner: { model: 'planner-model' }, merge: {} }
});
check('POST split pool (decompose) -> strategy decompose', r.status === 200 && r.data.pool.split.strategy === 'decompose', JSON.stringify(r.data.pool.split));
const sd = await chat('split-dec', newToken);
const sdContent = sd.data && sd.data.choices && sd.data.choices[0] && sd.data.choices[0].message.content;
check('split decompose: planner pecah -> 3 subtask merged', sd.status === 200 && /### subtask-1/.test(sdContent) && /### subtask-2/.test(sdContent) && /### subtask-3/.test(sdContent), String(sdContent).slice(0, 180));

mr = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + newToken } });
mj = await mr.json();
const splitModel = (mj.data || []).find(m => m.id === 'split-par');
check('/v1/models memuat split pool + owned_by source', splitModel && splitModel.owned_by === 'orchestrator', JSON.stringify(splitModel));

// ===== T23: split retry — worker flaky (gagal sekali) pulih lewat retry =====
r = await api('/api/pools', 'POST', {
  name: 'split-retry', type: 'split', source: 'orchestrator', baseURL: UP,
  keys: [
    { value: 'flakykey', model: 'm-flaky', source: 'flaky' },
    { value: 'STEADYKEY', model: 'm-steady', source: 'steady' }
  ],
  split: { strategy: 'parallel', retry: 2 }
});
check('POST split pool (retry) -> split.retry ternormalisasi', r.status === 200 && r.data.pool.split.retry === 2, JSON.stringify(r.data.pool.split));
const sr = await chat('split-retry', newToken);
const srContent = sr.data && sr.data.choices && sr.data.choices[0] && sr.data.choices[0].message.content;
check('split retry: worker flaky pulih -> merged 2 worker (flaky+steady)', sr.status === 200 && /### flaky/.test(srContent) && /### steady/.test(srContent), String(srContent).slice(0, 140));
{
  const lines = usageLines();
  const last = lines[lines.length - 1];
  check('split retry: 1 baris usage agregat ok (2 worker)', last && last.pool === 'split-retry' && last.ok === true && last.total_tokens === 36, JSON.stringify(last));
}

// ===== T24: model sources — opsi "Ambil model dari" pada form pool (provider + CLI terpasang) =====
r = await api('/api/model-sources');
check('model-sources: providers + clis registry (flag installed)', r.status === 200 && Array.isArray(r.data.providers) && r.data.providers.length >= 1 && Array.isArray(r.data.clis) && r.data.clis.length >= 15 && r.data.clis.every(c => typeof c.installed === 'boolean' && Array.isArray(c.defaultModels) && !!c.label), JSON.stringify(r.data).slice(0, 160));
const ocCli = (r.data.clis || []).find(c => c.id === 'opencode');
check('model-sources: opencode installed di sandbox (fake bin PATH) + defaultModels', !!ocCli && ocCli.installed === true && ocCli.defaultModels.join(',') === 'qwen3-coder,deepseek-chat', JSON.stringify(ocCli));
r = await api('/api/providers', 'POST', { name: 'Model Src Prov', baseURL: UP, apiKey: 'sk-src-1', model: 'prov-model' });
const srcProvId = r.data && r.data.id;
check('T24 seed: POST provider baseURL mock', r.status === 200 && !!srcProvId, JSON.stringify(r.data));
r = await api('/api/model-sources/models', 'POST', { kind: 'provider', id: srcProvId });
check('model-sources models provider: live /models mock -> up-model-a,b (from live)', r.status === 200 && r.data.ok === true && r.data.from === 'live' && r.data.models.join(',') === 'up-model-a,up-model-b', JSON.stringify(r.data));
r = await api('/api/providers', 'POST', { name: 'Model Src Fallback', baseURL: 'http://127.0.0.1:59999/v1', apiKey: 'sk-src-2', model: 'fb-model' });
const fbProvId = r.data && r.data.id;
r = await api('/api/model-sources/models', 'POST', { kind: 'provider', id: fbProvId });
check('model-sources models provider: live gagal (port mati) -> fallback model config', r.status === 200 && r.data.ok === true && r.data.from === 'config' && r.data.models.join(',') === 'fb-model' && !!r.data.warning, JSON.stringify(r.data));
r = await api('/api/model-sources/models', 'POST', { kind: 'cli', id: 'opencode' });
check('model-sources models cli: default model registry (tanpa network)', r.status === 200 && r.data.ok === true && r.data.from === 'registry' && r.data.models.join(',') === 'qwen3-coder,deepseek-chat', JSON.stringify(r.data));
r = await api('/api/model-sources/models', 'POST', { kind: 'cli', id: 'cli-tidak-ada' });
check('model-sources models cli unknown -> 404', r.status === 404);
r = await api('/api/model-sources/models', 'POST', { kind: 'bukan', id: 'x' });
check('model-sources models kind invalid -> 400', r.status === 400);
r = await api('/api/model-sources/models', 'POST', {});
check('model-sources models tanpa kind/id -> 400', r.status === 400);

// ===== T25: export / import pools =====
r = await api('/api/export');
check('T25 GET /api/export: bentuk {app,version,exportedAt,pools}', r.status === 200 && r.data.app === 'kykloo' && r.data.version === 1 && !!r.data.exportedAt && r.data.pools && typeof r.data.pools === 'object' && Object.keys(r.data.pools).length >= 1, JSON.stringify(r.data).slice(0, 150));

r = await api('/api/import', 'POST', { pools: { 'imp-a': { name: 'imp-a', baseURL: UP, keys: ['sk-imp-1', 'sk-imp-2'], model: 'm-imp' }, 'imp-b': { baseURL: UP, keys: ['sk-imp-b'] } } });
check('T25 import {pools}: 2 baru', r.status === 200 && r.data.added.length === 2 && r.data.added.includes('imp-a') && r.data.added.includes('imp-b') && r.data.invalid.length === 0, JSON.stringify(r.data));
check('T25 import tersimpan: keys+model ternormalisasi', readPools().pools['imp-a'].keys.length === 2 && readPools().pools['imp-a'].model === 'm-imp' && readPools().pools['imp-b'].model === 'imp-b');

r = await api('/api/import', 'POST', { pools: { 'imp-a': { baseURL: UP, keys: ['sk-imp-9'] } } });
check('T25 import nama sama -> updated, bukan dobel', r.status === 200 && r.data.updated.includes('imp-a') && !r.data.added.includes('imp-a'), JSON.stringify(r.data));

r = await api('/api/import', 'POST', [{ name: 'imp-array', baseURL: UP, keys: ['sk-arr'] }, { baseURL: 'bukan-url', keys: ['k'] }]);
check('T25 import array: valid masuk, baseURL invalid -> invalid', r.status === 200 && r.data.added.includes('imp-array') && r.data.invalid.length === 1 && /http/.test(r.data.invalid[0].reason), JSON.stringify(r.data));

r = await api('/api/import', 'POST', { pools: { '': { baseURL: UP, keys: ['k'] }, ['x'.repeat(121)]: { baseURL: UP, keys: ['k'] } } });
check('T25 import tanpa nama & nama >120 -> invalid', r.status === 200 && r.data.invalid.length === 2, JSON.stringify(r.data));

r = await api('/api/import', 'POST', { foo: 'bar' });
check('T25 import format tak dikenal -> 400', r.status === 400 && /Format import/.test(r.data.error || ''), JSON.stringify(r.data));

r = await api('/api/import', 'POST', { pools: { 'imp-single': { baseURL: UP, keys: 'sk-satu\nsk-dua' } } });
check('T25 import keys string multiline dipecah', r.status === 200 && r.data.added.includes('imp-single') && readPools().pools['imp-single'].keys.length === 2, JSON.stringify(r.data));

r = await api('/api/pools');
check('T25 pool hasil import tampil di GET /api/pools', r.status === 200 && r.data.pools['imp-a'] && r.data.pools['imp-array'] && r.data.pools['imp-single'], JSON.stringify(Object.keys(r.data.pools)));

// ===== T26: pool multi-model (N model berbagi keys, tambah setelah launch) =====
r = await api('/api/pools', 'POST', { name: 'multi-a', baseURL: UP, keys: ['sk-mm-1', 'sk-mm-2'], models: ['gpt-4o', { id: 'claude', model: 'claude-sonnet' }, 'gemini-pro'] });
check('T26 POST pool models[]: ternormalisasi + model = cermin models[0]', r.status === 200 && r.data.pool.models.length === 3 && r.data.pool.model === 'gpt-4o' && r.data.pool.models[1].model === 'claude-sonnet', JSON.stringify(r.data.pool && r.data.pool.models));

r = await api('/v1/models', 'GET', undefined, newToken);
const mmIds = (r.data.data || []).filter(m => m.id.startsWith('multi-a')).map(m => m.id + '=' + m.upstream_model);
check('T26 /v1/models: entri nama pool + <pool>:<modelId> SEMUA model (multi-model)', mmIds.join(' ') === 'multi-a=gpt-4o multi-a:gpt-4o=gpt-4o multi-a:claude=claude-sonnet multi-a:gemini-pro=gemini-pro', mmIds.join(' '));

received.length = 0;
let c = await chat('multi-a', newToken);
check('T26 chat nama pool → model default upstream (gpt-4o)', c.status === 200 && received.length === 1 && received[0].model === 'gpt-4o', JSON.stringify(received[received.length - 1] || null));
c = await chat('multi-a:claude', newToken);
check('T26 chat <pool>:<id> → model entri itu (claude-sonnet)', c.status === 200 && received[received.length - 1].model === 'claude-sonnet', JSON.stringify(received[received.length - 1] || null));
c = await chat('multi-a:gemini-pro', newToken);
check('T26 chat model lain → gemini-pro', c.status === 200 && received[received.length - 1].model === 'gemini-pro', JSON.stringify(received[received.length - 1] || null));
c = await chat('multi-a:gpt-4o', newToken);
check('T26 chat <pool>:<models[0].id> → 200 + upstream gpt-4o (bentuk default ber-prefix)', c.status === 200 && received[received.length - 1].model === 'gpt-4o', JSON.stringify(received[received.length - 1] || null));

const mmUsageLines = fs.readFileSync(USAGE, 'utf8').trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const mmUsage = mmUsageLines.filter(u => u.pool === 'multi-a').map(u => u.model);
check('T26 usage.jsonl: pool=multi-a, model per entri (bahan byModel)', mmUsage.includes('gpt-4o') && mmUsage.includes('claude-sonnet') && mmUsage.includes('gemini-pro'), mmUsage.join(','));
const mmModelIds = mmUsageLines.filter(u => u.pool === 'multi-a').map(u => u.modelId);
check('T26 usage.jsonl: modelId = id entri pool (gpt-4o/claude/gemini-pro)', mmModelIds.includes('gpt-4o') && mmModelIds.includes('claude') && mmModelIds.includes('gemini-pro'), mmModelIds.join(','));
r = await api('/api/stats?range=today');
const bmMM = (r.data.byModel || []).filter(b => b.pool === 'multi-a').map(b => b.model);
check('T26 /api/stats byModel: kunci = id entri (claude, bukan claude-sonnet)', bmMM.includes('gpt-4o') && bmMM.includes('claude') && bmMM.includes('gemini-pro'), bmMM.join(','));

r = await api('/api/pools/multi-a/models', 'POST', { model: 'llama-3' });
const keysBefore = readPools().pools['multi-a'].keys.map(k => k.value).join(',');
check('T26 POST model setelah launch: keys tidak tersentuh', r.status === 200 && r.data.added.length === 1 && keysBefore === 'sk-mm-1,sk-mm-2' && readPools().pools['multi-a'].models.length === 4, JSON.stringify(r.data));
r = await api('/v1/models', 'GET', undefined, newToken);
check('T26 model baru langsung terlihat di /v1/models tanpa restart', (r.data.data || []).some(m => m.id === 'multi-a:llama-3' && m.upstream_model === 'llama-3'));
c = await chat('multi-a:llama-3', newToken);
check('T26 chat model baru → upstream llama-3', c.status === 200 && received[received.length - 1].model === 'llama-3');

r = await api('/api/pools/multi-a/models', 'POST', { model: 'llama-3' });
check('T26 model id duplikat → 409', r.status === 409 && /sudah ada/i.test(r.data.error || ''), JSON.stringify(r.data));
r = await api('/api/pools/multi-a/models', 'POST', {});
check('T26 model tanpa id/nama → 400', r.status === 400, JSON.stringify(r.data));

r = await api('/api/pools/multi-a/models/claude', 'DELETE');
check('T26 DELETE model → hilang, default tetap gpt-4o', r.status === 200 && r.data.removed === 'claude' && r.data.pool.models.length === 3 && r.data.pool.model === 'gpt-4o', JSON.stringify(r.data.pool && r.data.pool.models));

r = await api('/api/pools', 'POST', { name: 'solo-mm', baseURL: UP, keys: ['sk-solo'], model: 'gpt-4o' });
r = await api('/api/pools/solo-mm/models', 'DELETE');
check('T26 DELETE model tanpa id → 404 (rute butuh model id)', r.status === 404, String(r.status));
// model default solo-mm bert ID "gpt-4o" → masih 1 model, tidak boleh dihapus
r = await api('/api/pools/solo-mm/models/gpt-4o', 'DELETE');
check('T26 hapus model terakhir → 400 (pool harus ≥1 model)', r.status === 400 && /minimal satu model/i.test(r.data.error || ''), JSON.stringify(r.data));

r = await api('/api/pools', 'POST', { name: 'colon:pool', baseURL: UP, keys: ['sk-colon'], models: ['m1', 'm2'] });
c = await chat('colon:pool:m2', newToken);
check('T26 nama pool mengandung colon → <pool>:<modelId> tetap resolve', r.status === 200 && c.status === 200 && received[received.length - 1].model === 'm2', JSON.stringify(received[received.length - 1] || null));

r = await api('/api/pools', 'POST', { name: 'bad-models', baseURL: UP, keys: ['k'], models: 'bukan-array' });
check('T26 models bukan array → 400', r.status === 400 && /array/i.test(r.data.error || ''), JSON.stringify(r.data));
r = await api('/api/pools', 'POST', { name: 'bad-models2', baseURL: UP, keys: ['k'], models: ['a', 'a'] });
check('T26 model id duplikat saat create → 400', r.status === 400 && /duplikat/i.test(r.data.error || ''), JSON.stringify(r.data));
r = await api('/api/pools', 'POST', { name: 'bad-models3', baseURL: UP, keys: ['k'], models: [{ model: 'x', baseURL: 'bukan-url' }] });
check('T26 baseURL model invalid → 400', r.status === 400 && /http/i.test(r.data.error || ''), JSON.stringify(r.data));

r = await api('/api/pools', 'GET');
const legacyPool = r.data.pools['imp-b']; // pool lama tanpa models[] (dibuat T25)
check('T26 kompat mundur: pool lama dapat models[] turunan', legacyPool && Array.isArray(legacyPool.models) && legacyPool.models.length === 1 && legacyPool.models[0].id === 'imp-b', JSON.stringify(legacyPool && legacyPool.models));

r = await api('/api/pools/multi-a/models/bukan-adal', 'DELETE');
check('T26 DELETE model tak dikenal → 404', r.status === 404, JSON.stringify(r.data));

// ===== T27: cost & budget (pricing USD/1M token + budget per pool) =====
r = await api('/api/settings/pricing', 'GET');
check('T27 GET pricing awal: kosong', r.status === 200 && r.data.ok === true && Object.keys(r.data.pricing || {}).length === 0, JSON.stringify(r.data));

r = await api('/api/settings/pricing', 'PUT', { pricing: { 'mock-model': { prompt: 100, completion: 100 } } });
check('T27 PUT pricing valid → tersimpan', r.status === 200 && r.data.pricing['mock-model'] && r.data.pricing['mock-model'].prompt === 100 && r.data.pricing['mock-model'].completion === 100, JSON.stringify(r.data));

r = await api('/api/settings/pricing', 'PUT', { pricing: { 'num-model': 5, 'mock-model': { prompt: 100, completion: 100 } } });
check('T27 PUT pricing angka polos → prompt=completion=5 (map replaces; mock-model dipertahankan)', r.status === 200 && r.data.pricing['num-model'] && r.data.pricing['num-model'].prompt === 5 && r.data.pricing['num-model'].completion === 5 && r.data.pricing['mock-model'] && r.data.pricing['mock-model'].prompt === 100, JSON.stringify(r.data));

r = await api('/api/settings/pricing', 'PUT', { pricing: { bad: { prompt: -1 } } });
check('T27 PUT pricing negatif → 400', r.status === 400 && /harga/i.test(r.data.error || ''), JSON.stringify(r.data));

r = await api('/api/settings/pricing', 'PUT', { pricing: 'bukan-objek' });
check('T27 PUT pricing non-objek → 400', r.status === 400, JSON.stringify(r.data));

r = await api('/api/pools', 'POST', { name: 'budget-a', baseURL: UP, keys: ['sk-bud-1'], model: 'mock-model', budget: { limit: 0.001, period: 'daily' } });
check('T27 POST pool dengan budget → ternormalisasi', r.status === 200 && r.data.pool.budget && r.data.pool.budget.limit === 0.001 && r.data.pool.budget.period === 'daily' && r.data.pool.budget.currency === 'USD', JSON.stringify(r.data.pool && r.data.pool.budget));

r = await api('/api/pools', 'POST', { name: 'budget-bad', baseURL: UP, keys: ['sk-bud-2'], model: 'mock-model', budget: { limit: 0 } });
check('T27 POST pool budget limit 0 → 400', r.status === 400 && /budget/i.test(r.data.error || ''), JSON.stringify(r.data));

// Mock upstream non-stream balas usage {prompt 11, completion 7} → harga 100/100 per 1M = 0.0018 per request.
c = await chat('budget-a', newToken);
check('T27 chat pertama budget-a → 200 (belanja 0 < limit)', c.status === 200, JSON.stringify(c.data || c.text));
c = await chat('budget-a', newToken);
check('T27 chat kedua budget-a → 429 budget_exceeded (0.0018 ≥ 0.001)', c.status === 429 && c.data && c.data.error && c.data.error.code === 'budget_exceeded', JSON.stringify(c.data));

r = await api('/api/pools/budget-a', 'PUT', { budget: null });
check('T27 PUT budget null → budget dibersihkan', r.status === 200 && r.data.pool.budget === null, JSON.stringify(r.data.pool && r.data.pool.budget));
c = await chat('budget-a', newToken);
check('T27 setelah budget dihapus → 200 lagi', c.status === 200, JSON.stringify(c.data || c.text));

r = await api('/api/pools', 'POST', { name: 'budget-noprice', baseURL: UP, keys: ['sk-bnp-1'], model: 'unpriced-model-z', budget: { limit: 0.0000001, period: 'daily' } });
c = await chat('budget-noprice', newToken);
check('T27 budget tanpa harga model → tidak ditegakkan (200)', r.status === 200 && c.status === 200, JSON.stringify({ post: r.status, chat: c.status }));

r = await api('/api/stats?range=today', 'GET');
const budA = (r.data.byPool || []).find(b => b.pool === 'budget-a');
check('T27 stats byPool: estimated_cost dari pricing (2×200 sukses = 0.0036)', budA && budA.estimated_cost === 0.0036, JSON.stringify(budA));
check('T27 stats totals: priced/unpriced requests terisi', typeof r.data.totals.priced_requests === 'number' && typeof r.data.totals.unpriced_requests === 'number' && r.data.totals.priced_requests >= 2, JSON.stringify([r.data.totals.priced_requests, r.data.totals.unpriced_requests]));

// ===== T28: /v1/embeddings + auto key-health (config) =====
r = await api('/v1/embeddings', 'POST', { model: 'multi-a', input: 'hello world' }, newToken);
check('T28 embeddings: 200 + passthrough list/usage (string input)', r.status === 200 && r.data.object === 'list' && Array.isArray(r.data.data) && r.data.data.length === 1 && r.data.usage && r.data.usage.prompt_tokens === 5, JSON.stringify(r.data));
r = await api('/v1/embeddings', 'POST', { model: 'multi-a', input: ['a', 'b', 'c'] }, newToken);
check('T28 embeddings: input array → 3 embedding', r.status === 200 && r.data.data.length === 3 && r.data.usage.prompt_tokens === 15, JSON.stringify(r.data));
r = await api('/v1/embeddings', 'POST', { input: 'x' }, newToken);
check('T28 embeddings tanpa model → 400 invalid_request_error', r.status === 400 && r.data.error && r.data.error.type === 'invalid_request_error', JSON.stringify(r.data.error));
r = await api('/v1/embeddings', 'POST', { model: 'tidak-ada', input: 'x' }, newToken);
check('T28 embeddings model tak dikenal → 404 model_not_found', r.status === 404 && r.data.error && r.data.error.code === 'model_not_found', JSON.stringify(r.data.error));
r = await api('/v1/embeddings', 'POST', { model: 'multi-a' }, newToken);
check('T28 embeddings tanpa input → 400', r.status === 400 && r.data.error && /input/i.test(r.data.error.message || ''), JSON.stringify(r.data.error));
r = await api('/api/pools', 'POST', { name: 'emb-fail', baseURL: UP, keys: ['keyFail', 'sk-emb-ok'], model: 'mock-embed' });
check('T28 pool emb-fail dibuat', r.status === 200, JSON.stringify(r.data));
r = await api('/v1/embeddings', 'POST', { model: 'emb-fail', input: 'failover test' }, newToken);
check('T28 embeddings failover: key 403 di-cooldown, key lain 200', r.status === 200 && r.data.object === 'list', JSON.stringify(r.data));
r = await api('/api/pools', 'GET');
const embFailKeys = r.data.pools['emb-fail'] && r.data.pools['emb-fail'].keys;
check('T28 embeddings: key 403 cooldownUntil terisi', embFailKeys && embFailKeys.some(k => k.cooldownUntil > 0), JSON.stringify(embFailKeys && embFailKeys.map(k => [k.value, k.cooldownUntil])));
r = await api('/api/cli-info', 'GET');
check('T28 cli-info memuat keyHealth (enabled/intervalMs)', r.data.keyHealth && typeof r.data.keyHealth.enabled === 'boolean' && typeof r.data.keyHealth.intervalMs === 'number', JSON.stringify(r.data.keyHealth));

// ===== T29: failover instan semua status gagal (401/402/408/5xx/network/timeout) + cooldown =====
const cooldownOf = (poolName, keyValue) => {
  const p = readPools().pools[poolName];
  const k = p && p.keys.find(x => x.value === keyValue);
  return k ? (k.cooldownUntil || 0) - Date.now() : -1;
};

await mkPool('p401', ['key401', 'OK401']);
let f401 = await chat('p401', newToken);
check('401 -> failover OK401', f401.status === 200 && f401.data.servedBy === 'OK401', f401.text);
check('401 cooldown ~60s', cooldownOf('p401', 'key401') > 55000 && cooldownOf('p401', 'key401') <= 60000, String(cooldownOf('p401', 'key401')));

await mkPool('p402', ['key402', 'OK402']);
let f402 = await chat('p402', newToken);
check('402 -> failover OK402', f402.status === 200 && f402.data.servedBy === 'OK402', f402.text);
const cd402 = cooldownOf('p402', 'key402');
check('402 quota cooldown default ~30 menit', cd402 > 1700000 && cd402 <= 1800000, String(cd402));

await mkPool('p402ra', ['key402ra', 'OK402B']);
let f402ra = await chat('p402ra', newToken);
const cd402ra = cooldownOf('p402ra', 'key402ra');
check('402 Retry-After dihormati (~9s)', f402ra.status === 200 && f402ra.data.servedBy === 'OK402B' && cd402ra > 7000 && cd402ra <= 9000, f402ra.text + ' cd=' + cd402ra);

await mkPool('p408', ['key408', 'OK408']);
let f408 = await chat('p408', newToken);
const cd408 = cooldownOf('p408', 'key408');
check('408 -> failover OK408 + cooldown ~60s', f408.status === 200 && f408.data.servedBy === 'OK408' && cd408 > 55000 && cd408 <= 60000, f408.text + ' cd=' + cd408);

// network error (baseURL per-key mati di pool mix) → pindah ke key kedua
r = await api('/api/pools', 'POST', {
  name: 'pnet', type: 'mix', baseURL: UP,
  keys: [
    { value: 'netdead', baseURL: 'http://127.0.0.1:59999/v1' },
    { value: 'OKNET', baseURL: UP }
  ]
});
check('POST pool pnet', r.status === 200, JSON.stringify(r.data));
let fnet = await chat('pnet', newToken);
const cdNet = cooldownOf('pnet', 'netdead');
const netErr = readPools().pools.pnet.keys[0].lastError || '';
check('network error -> failover OKNET + cooldown + lastError', fnet.status === 200 && fnet.data.servedBy === 'OKNET' && cdNet > 55000 && cdNet <= 60000 && netErr.length > 0, fnet.text + ' err=' + netErr);

// timeout: upstream menggantung > ATTEMPT_TIMEOUT_MS (800ms di env test) → failover segera
await mkPool('ptimeout', ['keySlow', 'OKTO']);
const tt = Date.now();
let fto = await chat('ptimeout', newToken);
const ttms = Date.now() - tt;
const cdSlow = cooldownOf('ptimeout', 'keySlow');
check('timeout upstream -> failover OKTO', fto.status === 200 && fto.data.servedBy === 'OKTO', fto.text);
check('timeout dihormati ATTEMPT_TIMEOUT_MS (~800ms, bukan 30s)', ttms >= 700 && ttms < 3000, String(ttms));
check('timeout key di-cooldown ~60s + lastError timeout', cdSlow > 55000 && cdSlow <= 60000 && /timeout/i.test(readPools().pools.ptimeout.keys[0].lastError || ''), 'cd=' + cdSlow + ' err=' + readPools().pools.ptimeout.keys[0].lastError);

// failover streaming: 500 sebelum header SSE → key berikutnya 200 SSE
await mkPool('pstreamfail', ['key500', 'SOK']);
const sres = await fetch(BASE + '/v1/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + newToken },
  body: JSON.stringify({ model: 'pstreamfail', stream: true, messages: [{ role: 'user', content: 'hi' }] })
});
const sbuf = await sres.text();
check('stream failover 500 -> 200 SSE dari SOK', sres.status === 200 && /"content":"halo "/.test(sbuf) && /\[DONE\]/.test(sbuf), sres.status + ' ' + sbuf.slice(0, 120));
check('stream failover: key500 cooldown + SOK used=1', cooldownOf('pstreamfail', 'key500') > 55000 && readPools().pools.pstreamfail.keys[1].used === 1, JSON.stringify(readPools().pools.pstreamfail.keys.map(k => [k.value, k.used, k.cooldownUntil > Date.now()])));

// Daftar provider terdaftar memungkinkan atribusi failover lintas provider.
const providerA = (await api('/api/providers', 'POST', { name: 'Mock A', baseURL: UP, model: 'm-first', apiKey: 'key500' })).data.id;
const providerB = (await api('/api/providers', 'POST', { name: 'Mock B', baseURL: `http://127.0.0.1:${UP2_PORT}/v1`, model: 'm-second', apiKey: 'up2key' })).data.id;
const providerError = (await api('/api/providers', 'POST', { name: 'Mock Error', baseURL: UP, model: 'error-model', apiKey: 'bodyerr200' })).data.id;
// MIX: override model/baseURL per-key tetap dipakai saat key pertama gagal
received.length = 0; received2.length = 0;
r = await api('/api/pools', 'POST', {
  name: 'pmixfail', type: 'mix', baseURL: UP,
  keys: [
    { value: 'key500', model: 'm-first', baseURL: UP, source: 'one' },
    { value: 'up2key', model: 'm-second', baseURL: `http://127.0.0.1:${UP2_PORT}/v1`, source: 'two' }
  ]
});
check('POST mix pmixfail', r.status === 200, JSON.stringify(r.data));
const fmix = await chat('pmixfail', newToken);
check('mix failover: key1 gagal di member-nya, key2 pakai override model/baseURL sendiri', fmix.status === 200 && fmix.data.servedBy === 'up2' && fmix.data.model === 'm-second' && received.some(x => x.key === 'key500' && x.model === 'm-first') && received2.some(x => x.key === 'up2key' && x.model === 'm-second'), JSON.stringify({ body: fmix.data && { servedBy: fmix.data.servedBy, model: fmix.data.model }, r1: received.map(x => [x.key, x.model]), r2: received2.map(x => [x.key, x.model]) }));

fs.appendFileSync(USAGE, JSON.stringify({ time: Date.now(), pool: 'legacy-provider-stats', model: 'legacy', ok: true }) + '\n');
r = await api('/api/stats?range=all');
const failoverRoutes = r.data.providerRoutes.filter(route => route.pool === 'pmixfail');
check('Analytics: failover mencatat satu request dan dua panggilan provider', r.data.byPool.find(pool => pool.pool === 'pmixfail')?.requests === 1 &&
  failoverRoutes.some(route => route.provider === providerA && route.errors === 1 && route.model === 'm-first') &&
  failoverRoutes.some(route => route.provider === providerB && route.errors === 0 && route.total_tokens === 5 && route.model === 'm-second'));
check('Analytics: event lama tetap tersedia dalam statistik', r.data.providerRoutes.some(route => route.provider === null && route.pool === 'legacy-provider-stats' && route.requests === 1));

r = await api('/api/model-sources/models', 'POST', { kind: 'provider', id: providerB });
check('Playground mengambil model dari provider tersimpan', r.status === 200 && r.data.models.includes('up2-model'));
r = await api('/api/providers/' + providerB + '/playground', 'POST', { model: 'up2-model', prompt: 'Halo' });
check('Playground menguji provider tanpa pool', r.status === 200 && r.data.ok && r.data.content === 'dari upstream2' && r.data.usage.total_tokens === 5 && !JSON.stringify(r.data).includes('up2key'));
r = await api('/api/providers/' + providerError + '/playground', 'POST', { model: 'error-model', prompt: 'Halo' });
check('Playground mendeteksi error_code dalam body HTTP 200', r.status === 200 && !r.data.ok && r.data.status === 200 && r.data.error.code === 'suspended');
r = await api('/api/stats?range=all');
check('Analytics: test langsung provider punya jalur Playground tanpa pool', r.data.providerRoutes.some(route =>
  route.provider === providerB && route.client === 'playground' && route.pool === '' && route.model === 'up2-model'));
console.log(`\n=== HASIL: ${pass} PASS, ${fail} FAIL ===`);
if (fail) console.log('--- server log ---\n' + log.join(''));
app.kill('SIGKILL');
upstream.close();
upstream2.close();
await sleep(250); // tunggu port 3999 benar-benar bebas sebelum test berikutnya
process.exit(fail ? 1 : 0);
