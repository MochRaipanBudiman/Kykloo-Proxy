// test/uitest-fluid.mjs — verifikasi layout fluid: tidak ada horizontal overflow + grid multi-kolom
// di lebar penuh / laptop / split-screen / mobile sempit. Chrome headless (CDP).
import fs from 'fs';
import path from 'path';
import http from 'http';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SB = '/tmp/opencode/iw/fluid-sandbox';
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(SB + '/home/.config/opencode', { recursive: true });
fs.mkdirSync(SB + '/xdg/opencode', { recursive: true });
fs.mkdirSync(SB + '/xdg/kilo', { recursive: true });
fs.mkdirSync(SB + '/bin', { recursive: true });
for (const bin of ['opencode', 'codex', 'aider', 'freebuff']) {
  const p = SB + '/bin/' + bin;
  fs.writeFileSync(p, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(p, 0o755);
}

const APP_PORT = 3998, UP_PORT = 4108;
const BASE = `http://127.0.0.1:${APP_PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, i = '') => { if (c) { pass++; console.log('PASS  ' + n); } else { fail++; console.log('FAIL  ' + n + (i ? ' :: ' + i : '')); } };

// ---------- mock upstream ----------
const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    let parsed = {}; try { parsed = JSON.parse(body); } catch {}
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'c1', object: 'chat.completion', model: parsed.model || 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'halo dari mock' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
  });
});
await new Promise(r => upstream.listen(UP_PORT, '127.0.0.1', r));
const UP = `http://127.0.0.1:${UP_PORT}/v1`;

// ---------- seed: 4 pool (sumber beda) + traffic utk monitoring ----------
const POOLS = SB + '/pools.json';
const key = v => ({ value: v, used: 0, cooldownUntil: 0, lastError: '', lastUsedAt: 0, lastTestedAt: 0, addedAt: Date.now() });
fs.writeFileSync(POOLS, JSON.stringify({ pools: {
  'deepseek-chat': { name: 'deepseek-chat', type: 'single', source: 'deepseek', baseURL: UP, model: 'deepseek-chat', keys: [key('sk-ds-1'), key('sk-ds-2')] },
  'freebuff:deepseek': { name: 'freebuff:deepseek', type: 'single', source: 'freebuff', baseURL: UP, model: 'deepseek-v4.1-flash', keys: [key('sk-fb-1')] },
  'kilo:qwen': { name: 'kilo:qwen', type: 'single', source: 'kilo', baseURL: UP, model: 'qwen3-coder', keys: [key('sk-kilo-1')] },
  'mix-collab': { name: 'mix-collab', type: 'mix', source: 'collab', baseURL: UP, model: '', keys: [key('A'), key('B'), key('C')] }
} }, null, 2));
const SETTINGS = SB + '/settings.json';
const TOKEN = 'ir-' + 'd'.repeat(48);
fs.writeFileSync(SETTINGS, JSON.stringify({ apiToken: TOKEN }, null, 2));
const USAGE = SB + '/usage.jsonl';

const log = [];
const app = spawn(process.execPath, ['server.js'], {
  cwd: PROJ,
  env: { ...process.env, HOME: SB + '/home', XDG_CONFIG_HOME: SB + '/xdg', PATH: SB + '/bin', PORT: String(APP_PORT), POOLS_PATH: POOLS, SETTINGS_PATH: SETTINGS, USAGE_PATH: USAGE, KYKLOO_NO_TRAY: '1', UPDATE_CHECK_ENABLED: 'false', KYKLOO_PID_FILE: SB + '/kykloo.pid' },
  stdio: ['ignore', 'pipe', 'pipe']
});
app.stdout.on('data', d => log.push(String(d)));
app.stderr.on('data', d => log.push('ERR ' + String(d)));
for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/api/cli-info')).ok) break; } catch {} await sleep(150); }
// Guard: proses child mati (port dipakai proses lama) → gagal eksplisit, bukan test server yatim.
if (app.exitCode !== null) { console.error('--- uitest-fluid: server gagal start ---\n' + log.join('')); process.exit(1); }
for (const m of ['deepseek-chat', 'freebuff:deepseek', 'kilo:qwen', 'mix-collab']) {
  await fetch(BASE + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN }, body: JSON.stringify({ model: m, messages: [{ role: 'user', content: 'hi' }] }) });
}
// seed provider (opencode.json sandbox) supaya seksi Providers punya kad untuk diaudit
for (const [name, baseURL] of [
  ['Provider Audit A', 'https://api.example.com/v1'],
  ['Provider Audit B nama-panjang-sekali', 'https://generativelanguage.googleapis.com/v1beta/openai']
]) {
  await fetch(BASE + '/api/providers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, baseURL, apiKey: 'sk-audit-' + name.split(' ').pop(), model: 'audit-model' }) });
}

// ---------- chrome CDP ----------
const profileDirFluid = '/tmp/opencode/iw/prof-fluid-' + Date.now(); // profil Chrome unik per run: localStorage bersih antar-run (n1)
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9334', '--window-size=1440,900', '--user-data-dir=' + profileDirFluid, 'about:blank'], { stdio: 'ignore' });
await sleep(1600);
const list = await (await fetch('http://127.0.0.1:9334/json/list')).json();
const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
await send('Runtime.enable'); await send('Page.enable');
await send('Page.navigate', { url: BASE + '/' });
await sleep(1700);

const gridCols = (elId) => ev(`return getComputedStyle(document.getElementById('${elId}')).gridTemplateColumns.split(' ').filter(Boolean).length`);

const WIDTHS = [
  { w: 1440, h: 900, label: 'desktop-penuh' },
  { w: 1024, h: 768, label: 'laptop' },
  { w: 768, h: 900, label: 'split-screen' },
  { w: 390, h: 844, label: 'mobile-sempit' }
];

for (const { w, h, label } of WIDTHS) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
  await sleep(450);
  for (const tab of ['pools', 'cli', 'monitor', 'playground']) {
    await ev(`document.getElementById('tab-${tab}').click(); return true`);
    await sleep(430);
    const ov = await ev(`return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }`);
    check(`overflow ${label} @${w}px · tab ${tab}: tanpa horizontal overflow`, ov.sw <= ov.cw + 1, JSON.stringify(ov));
    if (tab === 'pools') {
      for (const listId of ['list', 'pools']) {
      const clip = await ev(`
        const bad = [];
        const cards = document.querySelectorAll('#${listId} .card');
        if (!cards.length) bad.push('tidak ada kad dirender');
        cards.forEach((card, i) => {
          if (card.scrollWidth > card.clientWidth + 1) bad.push('kad#' + i + ': isi melebihi lebar kad');
          card.querySelectorAll('.btn').forEach(b => { if (b.scrollWidth > b.clientWidth + 1) bad.push('kad#' + i + ': tombol "' + b.textContent.trim() + '" terpotong'); });
          card.querySelectorAll('.card-title').forEach(t => { if (t.scrollWidth > t.clientWidth + 1) bad.push('kad#' + i + ': judul terpotong'); });
          card.querySelectorAll('.fact dt').forEach(d => { if (d.scrollWidth > d.clientWidth + 1) bad.push('kad#' + i + ': label "' + d.textContent.trim() + '" terpotong'); });
        });
        return bad;
      `);
        check(`tanpa clamping ${label} @${w}px · tab ${tab} #${listId}: teks/tombol/judul/label utuh`, Array.isArray(clip) && clip.length === 0, (clip || []).join('; '));
      }
    }
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`/tmp/opencode/iw/fluid-${label}-${w}.png`, Buffer.from(shot.result.data, 'base64'));
}

// ---------- jumlah kolom grid (multi-kolom saat lega, 1 saat sempit) ----------
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await ev(`document.getElementById('tab-pools').click(); return true`);
await sleep(450);
const poolsWide = await gridCols('pools');
check('pools @1440px: multi-kolom (>=2)', poolsWide >= 2, 'kolom=' + poolsWide);
await ev(`document.getElementById('tab-monitor').click(); return true`);
await sleep(600);
const kpiWide = await gridCols('mon-kpi');
check('KPI monitoring @1440px: auto-fit responsif (>=3)', kpiWide >= 3, 'kolom=' + kpiWide);
const tokenWide = await ev(`document.getElementById('tab-cli').click(); return new Promise(r=>setTimeout(()=>r(getComputedStyle(document.getElementById('cli-tokens')).gridTemplateColumns.split(' ').filter(Boolean).length),500))`);
check('token CLI @1440px: berdampingan (>=2)', tokenWide >= 2, 'kolom=' + tokenWide);

await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await ev(`document.getElementById('tab-pools').click(); return true`);
await sleep(450);
const poolsNarrow = await gridCols('pools');
check('pools @390px: 1 kolom (menyempit)', poolsNarrow === 1, 'kolom=' + poolsNarrow);

console.log(`\n=== HASIL FLUID: ${pass} PASS, ${fail} FAIL ===`);
if (fail) console.log('--- server log ---\n' + log.join(''));
ws.close(); chrome.kill(); app.kill('SIGKILL'); upstream.close();
// n-a (judge round 2): tunggu Chrome benar-benar exit sebelum hapus profil —
// rmSync yang race dengan shutdown Chrome menyisakan direktori skeleton.
await new Promise(res => { const t = setTimeout(res, 2500); chrome.once('exit', () => { clearTimeout(t); res(); }); });
fs.rmSync(profileDirFluid, { recursive: true, force: true }); // bersihkan profil Chrome run ini (n1)
await sleep(250);
process.exit(fail ? 1 : 0);
