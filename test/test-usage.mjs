// test-usage.mjs — unit test lib/usage.js: record/stats, cache, rotasi .1, baris rusak, rentang waktu.
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createUsage } = require('../lib/usage.js');

const SB = '/tmp/opencode/iw/usage-unit';
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(SB, { recursive: true });

let pass = 0, fail = 0;
function check(name, cond, info = '') {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (info ? ' :: ' + info : '')); }
}

// ---------- record + stats + cache ----------
const file = path.join(SB, 'usage.jsonl');
const usage = createUsage({ filePath: file });
check('record pertama true', usage.record({ pool: 'p1', client: 'default', status: 200, ok: true, latencyMs: 100, ttftMs: 40, prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, source: 'upstream', stream: false, failovers: 0, cooling: 0, error: '' }) === true);
let st = usage.stats({ range: 'today' });
check('stats awal: 1 request, total token 15', st.totals.requests === 1 && st.totals.total_tokens === 15 && st.totals.ok === 1, JSON.stringify(st.totals));
usage.record({ pool: 'p2', client: 'kilo', status: 429, ok: false, latencyMs: 200, ttftMs: null, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, source: 'upstream', stream: false, failovers: 1, cooling: 1, error: 'rate limited' });
st = usage.stats({ range: 'today' });
check('stats setelah record kedua (cache invalid): 2 request, 1 error', st.totals.requests === 2 && st.totals.errors === 1 && st.totals.error_rate === 50 && st.totals.failovers === 1 && st.totals.cooling === 1 && st.totals.clients === 2, JSON.stringify(st.totals));
check('byClient & byPool terisi', st.byClient.length === 2 && st.byPool.length === 2 && st.recent.length === 2 && st.recent[0].pool === 'p2', JSON.stringify({ c: st.byClient, p: st.byPool }));

// cache hit mengembalikan objek sama (tidak parse ulang) selama file tak berubah
const read1 = usage.readAll();
const read2 = usage.readAll();
check('readAll cache hit: array sama tanpa file berubah', read1 === read2 && read1.length === 2);

// edit eksternal: baris rusak + baris valid baru -> cache invalid, baris rusak dilewati
fs.appendFileSync(file, '{rusak setengah baris\n');
fs.appendFileSync(file, JSON.stringify({ time: Date.now(), pool: 'p3', client: 'opencode', ok: true, status: 200, prompt_tokens: 4, completion_tokens: 2, total_tokens: 6, latencyMs: 50, ttftMs: 10, source: 'estimated', stream: true, failovers: 0, cooling: 0 }) + '\n');
const read3 = usage.readAll();
check('baris rusak dilewati, baris valid eksternal terbaca', read3.length === 3 && read3[2].pool === 'p3', 'len=' + read3.length);
st = usage.stats({ range: 'today' });
check('stats memuat baris eksternal + estimated/upstream', st.totals.requests === 3 && st.totals.estimated_requests === 1 && st.totals.upstream_requests === 2 && st.totals.total_tokens === 21, JSON.stringify(st.totals));

// ---------- byModel (pool+model) — bahan diagram connection monitoring ----------
usage.record({ pool: 'p1', model: 'gpt-4o', client: 'default', status: 200, ok: true, latencyMs: 50, ttftMs: 20, prompt_tokens: 4, completion_tokens: 2, total_tokens: 6, source: 'upstream', stream: false, failovers: 0, cooling: 0, error: '' });
usage.record({ pool: 'p1', model: 'claude', client: 'kilo', status: 200, ok: true, latencyMs: 60, ttftMs: 25, prompt_tokens: 6, completion_tokens: 3, total_tokens: 9, source: 'upstream', stream: false, failovers: 0, cooling: 0, error: '' });
st = usage.stats({ range: 'today' });
const bmGpt = st.byModel.find(b => b.pool === 'p1' && b.model === 'gpt-4o');
const bmCl = st.byModel.find(b => b.pool === 'p1' && b.model === 'claude');
check('byModel: agregat per pool+model (requests/tokens/lastUsedAt)', bmGpt && bmGpt.requests === 1 && bmGpt.total_tokens === 6 && bmCl && bmCl.requests === 1 && bmCl.total_tokens === 9 && bmGpt.lastUsedAt > 0, JSON.stringify(st.byModel.filter(b => b.pool === 'p1')));
check('byModel: event tanpa model dikelompokkan "(tanpa model)"', st.byModel.some(b => b.pool === 'p1' && b.model === '(tanpa model)'), JSON.stringify(st.byModel.map(b => b.pool + '::' + b.model)));
// m1: byModel memakai modelId (id entri pool) bila ada; event lama tanpa modelId → fallback model
const u2 = createUsage({ filePath: path.join(SB, 'bymodel-id.jsonl') });
u2.record({ pool: 'P', model: 'gpt-4o-mini', modelId: 'fast', ok: true, status: 200, prompt_tokens: 2, completion_tokens: 1, total_tokens: 3, latencyMs: 5, ttftMs: 2, source: 'upstream', stream: false, failovers: 0, cooling: 0, error: '' });
u2.record({ pool: 'P', model: 'gpt-4o', ok: true, status: 200, prompt_tokens: 2, completion_tokens: 1, total_tokens: 3, latencyMs: 5, ttftMs: 2, source: 'upstream', stream: false, failovers: 0, cooling: 0, error: '' });
const bm2 = u2.stats({ range: 'today' }).byModel;
check('byModel: kunci = modelId bila ada, fallback nama model (event lama)', bm2.some(b => b.pool === 'P' && b.model === 'fast') && bm2.some(b => b.pool === 'P' && b.model === 'gpt-4o'), JSON.stringify(bm2.map(b => b.pool + '::' + b.model)));

// ---------- rotasi .1 (bounded) ----------
const rotFile = path.join(SB, 'rot.jsonl');
const rot = createUsage({ filePath: rotFile, maxBytes: 260 });
for (let i = 0; i < 4; i++) {
  rot.record({ pool: 'rot-' + i, client: 'default', status: 200, ok: true, latencyMs: 1, ttftMs: 1, prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, source: 'upstream', stream: false });
}
check('rotasi: arsip rot.jsonl.1 dibuat', fs.existsSync(rotFile + '.1'));
const rotActive = fs.readFileSync(rotFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
check('rotasi: file aktif hanya event terbaru', rotActive.length === 1 && rotActive[0].pool === 'rot-3', JSON.stringify(rotActive.map(e => e.pool)));
const rotStats = rot.stats({ range: 'all' });
check('rotasi: stats tidak menghitung arsip .1', rotStats.totals.requests === 1 && rotStats.totals.total_tokens === 2, JSON.stringify(rotStats.totals));

// ---------- rentang waktu ----------
const rangeFile = path.join(SB, 'range.jsonl');
const rUsage = createUsage({ filePath: rangeFile });
const DAY = 24 * 60 * 60 * 1000;
rUsage.record({ time: Date.now(), pool: 'baru', ok: true, status: 200, prompt_tokens: 2, completion_tokens: 1, total_tokens: 3, latencyMs: 10 });
rUsage.record({ time: Date.now() - 40 * DAY, pool: 'lama', ok: true, status: 200, prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, latencyMs: 10 });
const today = rUsage.stats({ range: 'today' });
const d24 = rUsage.stats({ range: '24h' });
const d7 = rUsage.stats({ range: '7d' });
const d30 = rUsage.stats({ range: '30d' });
const all = rUsage.stats({ range: 'all' });
check('range today/24h/7d/30d hanya event baru', today.totals.requests === 1 && d24.totals.requests === 1 && d7.totals.requests === 1 && d30.totals.requests === 1, JSON.stringify([today.totals.requests, d24.totals.requests, d7.totals.requests, d30.totals.requests]));
check('range all memuat event lama (40 hari)', all.totals.requests === 2 && all.totals.total_tokens === 13, JSON.stringify(all.totals));
check('range invalid fallback today', rUsage.stats({ range: 'bogus' }).range === 'today');
check('tanpa file stats kosong', createUsage({ filePath: path.join(SB, 'tidak-ada.jsonl') }).stats({ range: 'today' }).totals.requests === 0);

// ---------- cost: pricing USD per 1M token ----------
const costFile = path.join(SB, 'cost.jsonl');
const cUsage = createUsage({ filePath: costFile });
cUsage.record({ pool: 'pa', model: 'gpt-4o', ok: true, status: 200, prompt_tokens: 4, completion_tokens: 2, total_tokens: 6, latencyMs: 10 });
cUsage.record({ pool: 'pa', model: 'claude', ok: true, status: 200, prompt_tokens: 6, completion_tokens: 3, total_tokens: 9, latencyMs: 10 });
cUsage.record({ pool: 'pb', model: 'tanpa-harga', ok: true, status: 200, prompt_tokens: 100, completion_tokens: 100, total_tokens: 200, latencyMs: 10 });
const cPrice = { 'gpt-4o': { prompt: 100, completion: 200 }, 'claude': { prompt: 50, completion: 100 } };
// gpt-4o: (4*100 + 2*200)/1e6 = 0.0008 · claude: (6*50 + 3*100)/1e6 = 0.0006 · tanpa-harga: 0
const cst = cUsage.stats({ range: 'today', pricing: cPrice });
check('cost: totals.estimated_cost = jumlah harga per model', cst.totals.estimated_cost === 0.0014, String(cst.totals.estimated_cost));
check('cost: priced vs unpriced requests', cst.totals.priced_requests === 2 && cst.totals.unpriced_requests === 1, JSON.stringify([cst.totals.priced_requests, cst.totals.unpriced_requests]));
const cstGpt = cst.byModel.find(b => b.model === 'gpt-4o');
const cstCl = cst.byModel.find(b => b.model === 'claude');
check('cost: byModel estimated_cost per model', cstGpt && cstGpt.estimated_cost === 0.0008 && cstCl && cstCl.estimated_cost === 0.0006, JSON.stringify(cst.byModel.map(b => [b.model, b.estimated_cost])));
const cstPa = cst.byPool.find(b => b.pool === 'pa');
const cstPb = cst.byPool.find(b => b.pool === 'pb');
check('cost: byPool estimated_cost (pb tanpa harga = 0)', cstPa && cstPa.estimated_cost === 0.0014 && cstPb && cstPb.estimated_cost === 0, JSON.stringify(cst.byPool.map(b => [b.pool, b.estimated_cost])));
check('cost: buckets estimated_cost', cst.buckets.reduce((s, b) => s + b.estimated_cost, 0) === 0.0014, JSON.stringify(cst.buckets.map(b => b.estimated_cost)));
const cstNoPrice = cUsage.stats({ range: 'today' });
check('cost: tanpa pricing → estimated_cost 0 & semua unpriced', cstNoPrice.totals.estimated_cost === 0 && cstNoPrice.totals.priced_requests === 0 && cstNoPrice.totals.unpriced_requests === 3, JSON.stringify(cstNoPrice.totals));
const spend = cUsage.spendSince(0, cPrice);
check('spendSince: total + byPool per pool', spend.total === 0.0014 && spend.byPool.pa === 0.0014 && spend.byPool.pb === 0 && spend.requests === 3, JSON.stringify(spend));
const spendFuture = cUsage.spendSince(Date.now() + 3600000, cPrice);
check('spendSince: since masa depan → nol', spendFuture.total === 0 && spendFuture.requests === 0, JSON.stringify(spendFuture));

console.log(`\n=== HASIL USAGE UNIT: ${pass} PASS, ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
