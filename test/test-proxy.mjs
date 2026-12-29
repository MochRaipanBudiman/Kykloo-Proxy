import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SB = '/tmp/opencode/iw/proxysandbox';
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(SB, { recursive: true });
const PORT = 4001, UP_PORT = 4101;
const BASE = `http://127.0.0.1:${PORT}`;
const UP = `http://127.0.0.1:${UP_PORT}/v1`;
const POOLS = SB + '/pools.json';
const SETTINGS = SB + '/settings.json';
const USAGE = SB + '/usage.jsonl';
fs.mkdirSync(SB + '/bin', { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, i = '') => { if (c) { pass++; console.log('PASS  ' + n); } else { fail++; console.log('FAIL  ' + n + (i ? ' :: ' + i : '')); } };

const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    const key = (req.headers.authorization || '').replace('Bearer ', '');
    let parsed = {}; try { parsed = JSON.parse(body); } catch {}
    if (key === 'keyRate') { res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '4' }); return res.end('{"error":"rate limited"}'); }
    if (parsed.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"chunk":1}\n\n'); res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ servedBy: key, model: parsed.model }));
  });
});
await new Promise(r => upstream.listen(UP_PORT, '127.0.0.1', r));

fs.writeFileSync(POOLS, JSON.stringify({ pools: {
  p1: { name: 'p1', baseURL: UP, model: 'up-p1', keys: ['A', 'B', 'C'] },
  p2: { name: 'p2', baseURL: UP, model: 'up-p2', keys: ['keyRate', 'G1'] }
} }, null, 2));

const log = [];
const proc = spawn(process.execPath, ['proxy.js'], {
  cwd: PROJ,
  env: { ...process.env, PROXY_PORT: String(PORT), POOLS_PATH: POOLS, SETTINGS_PATH: SETTINGS, USAGE_PATH: USAGE, PATH: SB + '/bin', XDG_CONFIG_HOME: SB + '/xdg', HOME: SB + '/home' },
  stdio: ['ignore', 'pipe', 'pipe']
});
proc.stdout.on('data', d => log.push(String(d)));
proc.stderr.on('data', d => log.push('ERR ' + String(d)));
for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/v1/models'); if (r.status === 401) break; } catch {} await sleep(150); }
const token = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).apiToken;

const chat = async (model, extra = {}) => {
  const res = await fetch(BASE + '/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], ...extra })
  });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text, headers: res.headers };
};

check('proxy: token digenerate di SETTINGS_PATH (ir-<hex>)', /^ir-[0-9a-f]{48}$/.test(token || ''), token);
check('proxy: /v1/models tanpa token -> 401', (await fetch(BASE + '/v1/models')).status === 401);
const mr = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + token } });
const mj = await mr.json();
check('proxy: /v1/models berisi pool', mr.status === 200 && mj.data.map(m => m.id).sort().join(',') === 'p1,p2', JSON.stringify(mj));
const seq = [];
for (let i = 0; i < 6; i++) seq.push((await chat('p1')).data?.servedBy);
check('proxy: round robin A B C A B C', seq.join(' ') === 'A B C A B C', seq.join(' '));
check('proxy: model remap ke upstream', (await chat('p1')).data?.model === 'up-p1');
const fr = await chat('p2');
check('proxy: 429 failover ke G1', fr.status === 200 && fr.data?.servedBy === 'G1', fr.text);
const pj = JSON.parse(fs.readFileSync(POOLS, 'utf8'));
const cd = pj.pools.p2.keys[0].cooldownUntil - Date.now();
check('proxy: keyRate cooldown ~4s dari Retry-After', cd > 2500 && cd <= 4000, String(cd));
check('proxy: used tersimpan', pj.pools.p2.keys[1].used === 1 && pj.pools.p1.keys.map(k => k.used).join(',') === '3,2,2', JSON.stringify(Object.fromEntries(Object.entries(pj.pools).map(([k, v]) => [k, v.keys.map(x => x.used)]))));
const st = await chat('p1', { stream: true });
check('proxy: streaming SSE lewat', st.status === 200 && /text\/event-stream/.test(st.headers.get('content-type') || '') && st.text.includes('[DONE]'), st.status + ' ' + st.headers.get('content-type'));
check('proxy: / (dashboard) tidak dilayani -> 404', (await fetch(BASE + '/')).status === 404);
const bad = await fetch(BASE + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: '{bad' });
const badj = await bad.json();
check('proxy: JSON rusak -> 400 bentuk error OpenAI', bad.status === 400 && badj.error && typeof badj.error.message === 'string', JSON.stringify(badj));
const uLines = fs.existsSync(USAGE) ? fs.readFileSync(USAGE, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
check('proxy: usage.jsonl tercatat 9 chat (stream + failover + remap)', uLines.length === 9, 'lines=' + uLines.length);
check('proxy: usage default client + failover + stream tercatat', uLines.every(e => e.client === 'default' && typeof e.time === 'number') && uLines.some(e => e.failovers === 1 && e.ok === true && e.pool === 'p2') && uLines.some(e => e.stream === true && e.ok === true && e.pool === 'p1'), JSON.stringify(uLines.map(e => [e.pool, e.ok, e.stream, e.failovers, e.source])));
check('proxy: settings ditulis dengan tokens.default + apiToken cermin', (() => { const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); return s.tokens && s.tokens.default === token && s.apiToken === token; })());

console.log(`\n=== HASIL PROXY: ${pass} PASS, ${fail} FAIL ===`);
if (fail) console.log(log.join(''));
proc.kill('SIGKILL'); upstream.close();
await sleep(250); // tunggu port 4001 bebas
process.exit(fail ? 1 : 0);
