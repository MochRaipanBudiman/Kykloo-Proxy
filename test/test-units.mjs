// test-units.mjs — unit test lib/settings.js & lib/clients.js (cache, backup, validasi token, stale model, probe router).
import fs from 'fs';
import path from 'path';
import http from 'http';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createSettings, isValidClientId } = require('../lib/settings.js');
const { scanClients, probeRouters, ROUTER_PROVIDER_ID } = require('../lib/clients.js');

const SB = '/tmp/opencode/iw/unit-sandbox';
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(SB, { recursive: true });

let pass = 0, fail = 0;
function check(name, cond, info = '') {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (info ? ' :: ' + info : '')); }
}

// ================= settings =================
const S = path.join(SB, 'settings.json');
const LEGACY = 'ir-' + 'b'.repeat(48);
fs.writeFileSync(S, JSON.stringify({ apiToken: LEGACY }, null, 2));
const settings = createSettings(S);

const d1 = settings.read();
check('migrasi apiToken lama -> tokens.default + cermin apiToken', d1.tokens.default === LEGACY && d1.apiToken === LEGACY, JSON.stringify(d1));
const kilo = settings.ensureToken('kilo');
const opn = settings.ensureToken('opencode');
check('ensureToken membuat token unik & tersimpan', /^ir-[0-9a-f]{48}$/.test(kilo) && /^ir-[0-9a-f]{48}$/.test(opn) && new Set([LEGACY, kilo, opn]).size === 3);
const d2 = settings.read();
check('ensureToken idempoten (tidak membuat ulang)', settings.ensureToken('kilo') === kilo && d2.tokens.kilo === kilo && d2.tokens.opencode === opn);
check('matchToken default/kilo/opencode cocok, token salah null', settings.matchToken(LEGACY) === 'default' && settings.matchToken(kilo) === 'kilo' && settings.matchToken(opn) === 'opencode' && settings.matchToken('ir-salah') === null && settings.matchToken('') === null);
const rotKilo = settings.rotateToken('kilo');
check('rotateToken kilo: token baru, default tetap', rotKilo.client === 'kilo' && rotKilo.token !== kilo && settings.tokenFor('default') === LEGACY && settings.tokenFor('kilo') === rotKilo.token && settings.matchToken(kilo) === null && settings.matchToken(rotKilo.token) === 'kilo');
const rotDef = settings.rotateToken('default');
check('rotateToken default: apiToken ikut berubah', settings.read().apiToken === rotDef.token && settings.matchToken(LEGACY) === null && settings.matchToken(rotDef.token) === 'default');

// cache: edit eksternal terbaca ulang (ukuran file berubah)
const external = settings.read();
external.tokens.kilo = 'ir-' + 'c'.repeat(48);
fs.writeFileSync(S, JSON.stringify(external, null, 2));
check('cache settings invalid saat file berubah (edit eksternal)', settings.tokenFor('kilo') === 'ir-' + 'c'.repeat(48) && settings.matchToken('ir-' + 'c'.repeat(48)) === 'kilo');
const statBefore = fs.statSync(S).mtimeMs;
check('read berulang memakai cache (mtime file tidak ditulis ulang)', settings.read() && fs.statSync(S).mtimeMs === statBefore);

// isValidClientId
check('isValidClientId terima default/kilo/opencode/agent-1', ['default', 'kilo', 'opencode', 'agent-1', 'x_2'].every(isValidClientId));
check('isValidClientId tolak spasi/kosong/terlalu panjang/simbol', ['', ' ', 'a b', 'evil;rm', '-awal', 'a'.repeat(33), null, 42].every(x => !isValidClientId(x)));

// corrupt settings -> backup .corrupt-* + mulai bersih (tidak menimpa tanpa jejak)
const C = path.join(SB, 'corrupt.json');
fs.writeFileSync(C, '{ini bukan json');
const origWarn = console.warn;
const warnings = [];
console.warn = (...args) => warnings.push(args.join(' '));
const corruptBackupsBefore = fs.readdirSync(SB).filter(n => n.startsWith('corrupt.json.corrupt-')).length;
const cs = createSettings(C);
const dCorrupt = cs.read();
console.warn = origWarn;
const corruptBackups = fs.readdirSync(SB).filter(n => n.startsWith('corrupt.json.corrupt-'));
check('settings rusak: token default baru dibuat', /^ir-[0-9a-f]{48}$/.test(dCorrupt.tokens.default) && dCorrupt.apiToken === dCorrupt.tokens.default, JSON.stringify(dCorrupt));
check('settings rusak: backup .corrupt-<ts> dibuat berisi file asli', corruptBackups.length === corruptBackupsBefore + 1 && fs.readFileSync(path.join(SB, corruptBackups[0]), 'utf8') === '{ini bukan json', JSON.stringify(corruptBackups));
check('settings rusak: console.warn + file baru valid', warnings.length >= 1 && JSON.parse(fs.readFileSync(C, 'utf8')).tokens.default === dCorrupt.tokens.default);
// baca lagi tidak menambah backup terus-menerus
cs.read();
check('settings rusak: backup tidak berulang setelah file valid', fs.readdirSync(SB).filter(n => n.startsWith('corrupt.json.corrupt-')).length === corruptBackupsBefore + 1);

// ================= clients: stale karena model =================
const ENDPOINT = 'http://127.0.0.1:3999/v1';
const env = { HOME: SB + '/home', XDG_CONFIG_HOME: SB + '/xdg', PATH: SB + '/bin', APPDATA: SB + '/appdata' };
fs.mkdirSync(SB + '/xdg/opencode', { recursive: true });
fs.mkdirSync(SB + '/xdg/kilo', { recursive: true });
fs.mkdirSync(SB + '/home', { recursive: true });
fs.mkdirSync(SB + '/bin', { recursive: true });
fs.writeFileSync(SB + '/xdg/opencode/opencode.json', JSON.stringify({
  provider: { [ROUTER_PROVIDER_ID]: { npm: '@ai-sdk/openai-compatible', options: { baseURL: ENDPOINT, apiKey: 'tok-oc' }, models: { p1: { name: 'p1' } } } }
}, null, 2));
fs.writeFileSync(SB + '/xdg/kilo/kilo.json', JSON.stringify({
  provider: { [ROUTER_PROVIDER_ID]: { npm: '@ai-sdk/openai-compatible', options: { baseURL: ENDPOINT, apiKey: 'tok-kilo' }, models: { p1: { name: 'p1' }, p2: { name: 'p2' } } } }
}, null, 2));
const baseOpts = { endpoint: ENDPOINT, tokens: { opencode: 'tok-oc', kilo: 'tok-kilo' }, env, home: env.HOME, routerCandidates: [] };

let sc = await scanClients({ ...baseOpts, modelNames: ['p1'] });
let oc = sc.clients.find(c => c.id === 'opencode');
let kl = sc.clients.find(c => c.id === 'kilo');
check('scanClients: opencode cocok (model sama) -> tidak stale', oc.connected === true && oc.stale === false && oc.staleReason === null, JSON.stringify(oc));
check('scanClients: kilo model berlebih -> staleReason model', kl.connected === true && kl.stale === true && kl.staleReason === 'model' && /model/.test(kl.note || ''), JSON.stringify(kl));

sc = await scanClients({ ...baseOpts, modelNames: ['p1', 'p2'] });
oc = sc.clients.find(c => c.id === 'opencode');
kl = sc.clients.find(c => c.id === 'kilo');
check('scanClients: pool baru p2 -> opencode stale model, kilo tidak stale', oc.stale === true && oc.staleReason === 'model' && kl.stale === false, JSON.stringify({ o: [oc.stale, oc.staleReason], k: [kl.stale, kl.staleReason] }));

sc = await scanClients({ ...baseOpts, tokens: { opencode: 'tok-beda', kilo: 'tok-beda' }, modelNames: ['p1'] });
oc = sc.clients.find(c => c.id === 'opencode');
check('scanClients: token beda -> staleReason token', oc.stale === true && oc.staleReason === 'token', JSON.stringify(oc));
sc = await scanClients({ ...baseOpts, tokens: { opencode: 'tok-beda', kilo: 'tok-beda' }, modelNames: ['p1', 'p2'] });
oc = sc.clients.find(c => c.id === 'opencode');
check('scanClients: token + model beda -> staleReason gabungan', oc.stale === true && oc.staleReason === 'token, model', JSON.stringify(oc));
const noModels = await scanClients({ ...baseOpts, tokens: { opencode: 'tok-beda', kilo: 'tok-kilo' } });
check('scanClients: tanpa modelNames (null) -> tidak cek model', noModels.clients.find(c => c.id === 'opencode').staleReason === 'token' && noModels.clients.find(c => c.id === 'kilo').stale === false);

// ================= probeRouters: excludePorts, timeout = tidak listen =================
const router = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ data: [{ id: 'm-b' }, { id: 'm-a' }] }));
});
await new Promise(r => router.listen(0, '127.0.0.1', r));
const livePort = router.address().port;
const hang = http.createServer((req, res) => { /* sengaja tidak pernah menjawab */ });
await new Promise(r => hang.listen(0, '127.0.0.1', r));
const hangPort = hang.address().port;
// port kosong: cari port yang tidak listen dengan menutup server sementara
const tmpSrv = http.createServer();
await new Promise(r => tmpSrv.listen(0, '127.0.0.1', r));
const closedPort = tmpSrv.address().port;
await new Promise(r => tmpSrv.close(r));

const cands = [
  { id: 'live', name: 'Live', port: livePort },
  { id: 'hang', name: 'Hang', port: hangPort },
  { id: 'closed', name: 'Closed', port: closedPort },
  { id: 'excluded', name: 'Excluded', port: livePort + 0 }
];
// excludePorts pakai port live -> hanya kandidat non-live tersisa
const res1 = await probeRouters({ candidates: [{ id: 'live', name: 'Live', port: livePort }, { id: 'closed', name: 'Closed', port: closedPort }], excludePorts: [livePort], timeoutMs: 300 });
check('probeRouters: excludePorts membuang kandidat', res1.length === 1 && res1[0].id === 'closed', JSON.stringify(res1.map(r => [r.id, r.running])));
const res2 = await probeRouters({ candidates: [{ id: 'live', name: 'Live', port: livePort }], timeoutMs: 500 });
check('probeRouters: server hidup -> running=true + models diurutkan', res2[0].running === true && res2[0].ok === true && res2[0].models.join(',') === 'm-a,m-b', JSON.stringify(res2[0]));
const res3 = await probeRouters({ candidates: [{ id: 'closed', name: 'Closed', port: closedPort }], timeoutMs: 300 });
check('probeRouters: port kosong -> running=false error tidak listen', res3[0].running === false && res3[0].ok === false && /tidak ada yang listen/.test(res3[0].error || ''), JSON.stringify(res3[0]));
const t0 = Date.now();
const res4 = await probeRouters({ candidates: [{ id: 'hang', name: 'Hang', port: hangPort }], timeoutMs: 120 });
const elapsed = Date.now() - t0;
check('probeRouters: timeout -> running=false (bukan listen) + error timeout', res4[0].running === false && res4[0].ok === false && /timeout/.test(res4[0].error || '') && elapsed < 1500, JSON.stringify({ r: res4[0], elapsed }));

router.close(); hang.close();
// paksa koneksi hang ditutup supaya proses keluar bersih
if (typeof hang.closeAllConnections === 'function') hang.closeAllConnections();

// ================= store: normalizeKey / normalizePool (field mix) =================
{
  const { normalizeKey, normalizePool } = require('../lib/store.js');
  const k1 = normalizeKey('sk-abc');
  check('normalizeKey string -> value + field mix default kosong', k1 && k1.value === 'sk-abc' && k1.model === '' && k1.baseURL === '' && k1.source === '' && k1.used === 0, JSON.stringify(k1));
  const k2 = normalizeKey({ value: 'sk-x', model: 'm-alpha', baseURL: 'https://x/v1', source: 'kilo', used: 3 });
  check('normalizeKey object -> model/baseURL/source/used dipertahankan', k2.value === 'sk-x' && k2.model === 'm-alpha' && k2.baseURL === 'https://x/v1' && k2.source === 'kilo' && k2.used === 3, JSON.stringify(k2));
  check('normalizeKey kosong -> null', normalizeKey('') === null && normalizeKey({ value: '  ' }) === null);
  const k3 = normalizeKey({ value: 'sk-old' }); // JSON versi lama tanpa lastErrorCode
  check('normalizeKey lama -> lastErrorCode default kosong (backward-compatible)', k3 && k3.lastErrorCode === '', JSON.stringify(k3));
  const k4 = normalizeKey({ value: 'sk-new', lastErrorCode: 'suspended', lastError: 'akun suspended' });
  check('normalizeKey simpan lastErrorCode dari body error', k4.lastErrorCode === 'suspended' && k4.lastError === 'akun suspended', JSON.stringify(k4));
  const p1 = normalizePool('p-x', { type: 'mix', source: 'collab', baseURL: 'https://a/v1', model: 'm', keys: [{ value: 'A', model: 'm-alpha' }, { value: 'A', model: 'dup' }] });
  check('normalizePool: type/source terbaca + key duplikat disaring', p1.type === 'mix' && p1.source === 'collab' && p1.keys.length === 1 && p1.keys[0].value === 'A', JSON.stringify(p1));
  const p2 = normalizePool('p-y', {});
  check('normalizePool default: type single, source kosong', p2.type === 'single' && p2.source === '' && p2.keys.length === 0, JSON.stringify(p2));
  const { normalizeSplit } = require('../lib/store.js');
  const s1 = normalizeSplit({ strategy: 'decompose', planner: { model: 'p', baseURL: 'https://p/v1', apiKey: 'sk-p' }, merge: { model: 'm' } });
  check('normalizeSplit: strategy/planner/merge ternormalisasi', s1.strategy === 'decompose' && s1.planner.model === 'p' && s1.planner.baseURL === 'https://p/v1' && s1.merge.model === 'm', JSON.stringify(s1));
  const s2 = normalizeSplit({});
  check('normalizeSplit default: parallel + node kosong', s2.strategy === 'parallel' && s2.planner.model === '' && s2.merge.model === '', JSON.stringify(s2));
  check('normalizeSplit: retry default 1 + clamp 0-5 + non-angka->1', s2.retry === 1 && normalizeSplit({ retry: 9 }).retry === 5 && normalizeSplit({ retry: 0 }).retry === 0 && normalizeSplit({ retry: 'x' }).retry === 1, JSON.stringify({ d: s2.retry, hi: normalizeSplit({ retry: 9 }).retry, zero: normalizeSplit({ retry: 0 }).retry, nan: normalizeSplit({ retry: 'x' }).retry }));
  const p3 = normalizePool('p-split', { type: 'split', source: 'orch', keys: ['A'] });
  check('normalizePool type split + split default', p3.type === 'split' && p3.split && p3.split.strategy === 'parallel', JSON.stringify({ type: p3.type, split: p3.split }));
}

// ================= clients: modelSource + defaultModels =================
{
  const { CLIENTS } = require('../lib/clients.js');
  const fbDef = CLIENTS.find(c => c.id === 'freebuff');
  check('registry: freebuff terdaftar sbg model source', fbDef && fbDef.modelSource === true && Array.isArray(fbDef.defaultModels) && fbDef.defaultModels.length >= 2, JSON.stringify(fbDef && { id: fbDef.id, ms: fbDef.modelSource, dm: fbDef.defaultModels }));
  check('registry: semua CLI modelSource punya defaultModels', CLIENTS.filter(c => c.modelSource).every(c => Array.isArray(c.defaultModels) && c.defaultModels.length > 0));
  check('registry: 15 CLI total', CLIENTS.length === 15, 'len=' + CLIENTS.length);
}

console.log(`\n=== HASIL UNIT: ${pass} PASS, ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
