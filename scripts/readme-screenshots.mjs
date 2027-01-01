// scripts/readme-screenshots.mjs — ambil screenshot dashboard untuk README
// Jalankan: node scripts/readme-screenshots.mjs
// Hasil: docs/screenshots/*.png
import fs from 'fs';
import http from 'http';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SB = '/tmp/opencode/iw/shot';
const OUT = path.join(PROJ, 'docs', 'screenshots');

fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(SB, { recursive: true });
fs.mkdirSync(path.join(SB, 'home', '.config'), { recursive: true });
fs.mkdirSync(path.join(SB, 'xdg', 'opencode'), { recursive: true });
fs.mkdirSync(path.join(SB, 'xdg', 'kilo'), { recursive: true });
fs.mkdirSync(path.join(SB, 'bin'), { recursive: true });
fs.mkdirSync(OUT, { recursive: true });
for (const bin of ['opencode', 'codex', 'aider']) {
  const p = path.join(SB, 'bin', bin);
  fs.writeFileSync(p, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(p, 0o755);
}

const APP_PORT = 3998, UP_PORT = 4101, CDP_PORT = 9345;
const BASE = `http://127.0.0.1:${APP_PORT}`;
const UP = `http://127.0.0.1:${UP_PORT}/v1`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = Date.now();

// --- mock upstream supaya request gateway sukses (tanpa API key asli) ---
const upstream = http.createServer((req, res) => {
  const key = (req.headers.authorization || '').replace('Bearer ', '');
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-alpha' }, { id: 'mock-beta' }] }));
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      let parsed = {}; try { parsed = JSON.parse(body); } catch {}
      const content = parsed.messages && parsed.messages[0] && parsed.messages[0].content;
      const out = {
        id: 'c1', object: 'chat.completion', model: parsed.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'Halo! Ini jawaban contoh dari Kyklóo.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 18 + Math.floor(Math.random() * 10), completion_tokens: 42 + Math.floor(Math.random() * 30), total_tokens: 60 + Math.floor(Math.random() * 40) }
      };
      if (parsed.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: parsed.model, choices: [{ index: 0, delta: { content: 'halo ' } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: parsed.model, choices: [{ index: 0, delta: { content: 'contoh' } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: parsed.model, choices: [], usage: out.usage }) + '\n\n');
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
    });
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise(r => upstream.listen(UP_PORT, '127.0.0.1', r));

// --- seed data contoh (key palsu, tanpa rahasia asli) ---
fs.writeFileSync(path.join(SB, 'xdg', 'opencode', 'opencode.json'), JSON.stringify({
  $schema: 'https://opencode.ai/config.json',
  model: 'kykloo-router/auto',
  provider: {
    'kykloo-router': { npm: '@ai-sdk/openai-compatible', name: 'Kyklóo Router', options: { baseURL: BASE + '/v1', apiKey: 'sk-kykloo-demo' } }
  }
}, null, 2));
fs.writeFileSync(path.join(SB, 'xdg', 'kilo', 'kilo.json'), JSON.stringify({
  provider: {
    'kykloo-router': { npm: '@ai-sdk/openai-compatible', name: 'Kyklóo Router', options: { baseURL: BASE + '/v1', apiKey: 'sk-kykloo-demo' } }
  }
}, null, 2));

const POOLS = path.join(SB, 'pools.json');
const SETTINGS = path.join(SB, 'settings.json');
const USAGE = path.join(SB, 'usage.jsonl');
fs.writeFileSync(POOLS, JSON.stringify({ pools: {
  'deepseek-chat': { name: 'deepseek-chat', baseURL: UP, model: 'deepseek-chat', keys: [
    { value: 'sk-demo-aaaaaaaaaaaa1111', used: 128, lastUsedAt: now - 90000, lastTestedAt: now - 120000, addedAt: now - 3600000 },
    { value: 'sk-demo-bbbbbbbbbbbb2222', used: 87, lastUsedAt: now - 60000, addedAt: now - 3600000 }
  ] },
  'gpt-4o-mini': { name: 'gpt-4o-mini', baseURL: UP, model: 'gpt-4o-mini', keys: [
    { value: 'sk-demo-cccccccccccc3333', used: 64, lastUsedAt: now - 30000, addedAt: now - 7200000 }
  ] },
  'claude-3-5-sonnet': { name: 'claude-3-5-sonnet', baseURL: UP, model: 'claude-3-5-sonnet', keys: [
    { value: 'bad-key-0000000000001111', used: 2, cooldownUntil: now + 45000, lastError: 'rate limited', lastUsedAt: now - 60000, addedAt: now - 1800000 },
    { value: 'sk-demo-dddddddddddd4444', used: 19, lastUsedAt: now - 45000, addedAt: now - 1800000 }
  ] }
} }, null, 2));

// --- start server sandbox ---
const log = [];
const app = spawn(process.execPath, ['server.js'], {
  cwd: PROJ,
  env: { ...process.env, HOME: path.join(SB, 'home'), XDG_CONFIG_HOME: path.join(SB, 'xdg'), PATH: path.join(SB, 'bin') + ':' + process.env.PATH,
    PORT: String(APP_PORT), POOLS_PATH: POOLS, SETTINGS_PATH: SETTINGS, USAGE_PATH: USAGE,
    KYKLOO_NO_TRAY: '1', UPDATE_CHECK_ENABLED: 'false', KYKLOO_PID_FILE: path.join(SB, 'kykloo.pid') },
  stdio: ['ignore', 'pipe', 'pipe']
});
app.stdout.on('data', d => log.push(String(d)));
app.stderr.on('data', d => log.push('ERR ' + String(d)));

for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/api/cli-info')).ok) break; } catch {} await sleep(150); }
if (app.exitCode !== null) { console.error('--- server gagal start ---\n' + log.join('')); process.exit(1); }

// --- traffic supaya tab Usage/Analytics terisi (sebelum auth aktif) ---
const cliInfo = await (await fetch(BASE + '/api/cli-info')).json();
const TOK_DEFAULT = cliInfo.tokens.default;
async function gwChat(body) {
  const res = await fetch(BASE + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOK_DEFAULT }, body: JSON.stringify(body) });
  await res.text();
  return res.status;
}
await gwChat({ model: 'deepseek-chat', messages: [{ role: 'user', content: 'Halo, jelaskan apa itu Kyklóo' }] });
await gwChat({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'Buatkan contoh JSON config' }] });
await gwChat({ model: 'claude-3-5-sonnet', stream: true, messages: [{ role: 'user', content: 'Tulis paragraf contoh' }] });
await gwChat({ model: 'deepseek-chat', messages: [{ role: 'user', content: 'Terjemahkan ke Bahasa Indonesia' }] });
await gwChat({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'Contoh penggunaan API' }] });
await gwChat({ model: 'model-tidak-ada', messages: [{ role: 'user', content: 'hi' }] }); // error 404 utk event log
await sleep(500);

// --- set password demo supaya dashboard muncul dalam state ter-login ---
await fetch(BASE + '/api/auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'demo-dashboard-123', remember: true }) }).then(r => r.json()).catch(() => null);

// --- chrome CDP headless ---
const profileDir = path.join(SB, 'profile');
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${CDP_PORT}`, '--window-size=1440,900', '--user-data-dir=' + profileDir, 'about:blank'], { stdio: 'ignore' });
await sleep(1800);
const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error('JSERR: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
  return r.result?.result?.value;
};
await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });

const WAIT = `const waitFor = async (fn, ms=5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return v; } catch(e){} await new Promise(r => setTimeout(r, 80)); } return null; };`;

// --- login ---
await send('Page.navigate', { url: BASE + '/' });
await sleep(1200);
await ev(`${WAIT} ${`return await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'demo-dashboard-123', remember: true }) }).then(r => r.ok);`}`);
await send('Page.navigate', { url: BASE + '/' });
await sleep(1600);
await ev(`${WAIT} return !!document.querySelector('.nav-item[data-tab="pools"]') && !document.getElementById('panel-pools').hidden;`);

async function shot(tab, file) {
  await ev(`document.querySelector('.nav-item[data-tab="${tab}"]').click(); return true`);
  await sleep(1400); // tunggu render + animasi
  const s = await send('Page.captureScreenshot', { format: 'png' });
  const p = path.join(OUT, file);
  fs.writeFileSync(p, Buffer.from(s.result.data, 'base64'));
  console.log('saved ' + p + ' (' + Math.round(fs.statSync(p).size / 1024) + ' KB)');
}

await shot('pools', 'dashboard-models-keys.png');
await shot('cli', 'dashboard-cli.png');
await shot('monitor', 'dashboard-monitor.png');
await shot('playground', 'dashboard-playground.png');
await shot('settings', 'dashboard-settings.png');

ws.close(); chrome.kill(); app.kill(); upstream.close();
await new Promise(res => { const t = setTimeout(res, 2500); chrome.once('exit', () => { clearTimeout(t); res(); }); });
console.log('selesai');