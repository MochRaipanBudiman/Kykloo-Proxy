// verify/check-resolution.mjs — property checker (level: sampled) untuk
// resolusi model gateway: fungsi ASLI resolveModel (lib/gateway.js) +
// normalizePool/poolModels/normalizeModel (lib/store.js).
// Enam kind properti: state, transitions, preconditions, postconditions,
// invariants, liveness — dengan nilai edge (kosong, colon di ujung/awal,
// duplikat, models kosong, nama pool mengandung colon, input non-string).
import store from '../lib/store.js';
import gateway from '../lib/gateway.js';

const { normalizePool, normalizeModel, poolModels } = store;
const { resolveModel } = gateway;

let pass = 0;
let fail = 0;
const failures = [];

function check(kind, name, fn) {
  try {
    const err = fn();
    if (err) throw new Error(err);
    pass++;
    console.log(`PASS  [${kind}] ${name}`);
  } catch (e) {
    fail++;
    failures.push(`[${kind}] ${name}: ${e.message}`);
    console.log(`FAIL  [${kind}] ${name}: ${e.message}`);
  }
}

function eq(a, b, msg) {
  if (a !== b) throw new Error(`${msg || 'nilai'}: dapat ${JSON.stringify(a)}, harap ${JSON.stringify(b)}`);
}

/* ---------- STATE: bentuk pool ternormalisasi & entri model ---------- */
const p = normalizePool('poolA', {
  baseURL: 'https://api.example/v1',
  models: ['gpt-4o', { id: 'claude', model: 'claude-sonnet', baseURL: 'https://anthropic.example/v1' }, { model: 'gemini' }],
  keys: ['sk-1', 'sk-2']
});

check('state', 'pool ternormalisasi punya shape lengkap', () => {
  eq(p.name, 'poolA', 'name');
  eq(p.type, 'single', 'type default');
  eq(Array.isArray(p.models), true, 'models array');
  eq(Array.isArray(p.keys), true, 'keys array');
  eq(p.keys.length, 2, 'keys jumlah');
});

check('state', 'entri model ternormalisasi {id, model, baseURL}', () => {
  const m0 = p.models[0];
  eq(m0.id, 'gpt-4o', 'id string polos');
  eq(m0.model, 'gpt-4o', 'model string polos');
  eq(m0.baseURL, '', 'baseURL kosong');
  const m1 = p.models[1];
  eq(m1.id, 'claude', 'id objek');
  eq(m1.model, 'claude-sonnet', 'model objek');
  eq(m1.baseURL, 'https://anthropic.example/v1', 'baseURL override');
  eq(p.models[2].id, 'gemini', 'hanya model → id = model');
});

check('state', 'pool tanpa models[] diturunkan dari field model (kompat mundur)', () => {
  const old = normalizePool('deepseek-chat', { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat', keys: ['sk-x'] });
  eq(old.models.length, 1, 'satu model');
  eq(old.models[0].id, 'deepseek-chat', 'id = model');
  eq(old.model, 'deepseek-chat', 'mirror');
});

check('state', 'pool tanpa model & tanpa models → id = nama pool', () => {
  const bare = normalizePool('namapool', { keys: [] });
  eq(bare.models.length, 1, 'satu model');
  eq(bare.models[0].id, 'namapool', 'id dari nama pool');
});

/* ---------- PRECONDITIONS: input yang harus ditolak/dinormalisasi ---------- */
check('pre', 'normalizeModel menolak input kosong', () => {
  eq(normalizeModel(null), null, 'null');
  eq(normalizeModel(''), null, 'string kosong');
  eq(normalizeModel('   '), null, 'spasi');
  eq(normalizeModel({}), null, 'objek kosong');
  eq(normalizeModel(0), null, 'angka');
  eq(normalizeModel({ id: '  x  ', model: '' }).id, 'x', 'trim id');
});

check('pre', 'normalizePool melewatkan entri model invalid & duplikat', () => {
  const pp = normalizePool('dup', { models: ['a', 'a', '', null, { model: 'b' }, 'a:b'], keys: [] });
  eq(pp.models.length, 3, 'a, b, a:b — duplikat & kosong dibuang');
  eq(pp.models.map(m => m.id).join(','), 'a,b,a:b', 'urutan id');
});

/* ---------- TRANSITIONS + POSTCONDITIONS: resolveModel ---------- */
const pools = {
  poolA: p,
  'freebuff:flash': normalizePool('freebuff:flash', { baseURL: 'https://freebuff.llm.pm/v1', models: ['deepseek-v4.1-flash', 'qwen-max'], keys: ['sk-f'] }),
  solo: normalizePool('solo', { baseURL: 'https://api.openai.com/v1', model: 'gpt-4o', keys: ['sk-o'] })
};

check('post', 'nama pool persis → model default (models[0])', () => {
  const r = resolveModel(pools, 'poolA');
  eq(r && r.pool.name, 'poolA', 'pool');
  eq(r && r.model.id, 'gpt-4o', 'model default');
});

check('post', 'pool single-model lama → model dari field model', () => {
  const r = resolveModel(pools, 'solo');
  eq(r && r.model.id, 'gpt-4o', 'model');
  eq(r && r.model.model, 'gpt-4o', 'upstream');
});

check('post', '<pool>:<modelId> → entri yang cocok', () => {
  const r = resolveModel(pools, 'poolA:claude');
  eq(r && r.pool.name, 'poolA', 'pool');
  eq(r && r.model.model, 'claude-sonnet', 'model upstream entri');
});

check('post', 'nama pool mengandung colon → id kandidat penuh tetap resolve', () => {
  const r = resolveModel(pools, 'freebuff:flash:qwen-max');
  eq(r && r.pool.name, 'freebuff:flash', 'pool');
  eq(r && r.model.id, 'qwen-max', 'model');
});

check('post', 'model id tidak dikenal → null (404 di pemanggil)', () => {
  eq(resolveModel(pools, 'poolA:tidak-ada'), null, 'null');
});

check('post', 'pool tidak dikenal → null', () => {
  eq(resolveModel(pools, 'pool-x:gpt-4o'), null, 'null');
  eq(resolveModel(pools, 'pool-x'), null, 'null');
});

check('trans', 'case-sensitive: ID beda huruf besar/kecil tidak resolve', () => {
  eq(resolveModel(pools, 'PoolA:claude'), null, 'null');
  eq(resolveModel(pools, 'poolA:CLAUDE'), null, 'null');
});

/* ---------- INVARIANTS ---------- */
check('inv', 'invariant: pool.model selalu cermin models[0].model', () => {
  for (const pool of Object.values(pools)) {
    if (pool.model !== pool.models[0].model) throw new Error(`${pool.name}: model ${pool.model} != models[0].model ${pool.models[0].model}`);
  }
});

check('inv', 'invariant: poolModels selalu ≥1 entri untuk pool ternormalisasi', () => {
  for (const pool of Object.values(pools)) {
    const list = poolModels(pool);
    if (!list.length) throw new Error(pool.name + ': models kosong');
    for (const m of list) {
      if (!m.id || !m.model) throw new Error(pool.name + ': entri tanpa id/model');
    }
  }
});

check('inv', 'invariant: ids unik dalam satu pool', () => {
  for (const pool of Object.values(pools)) {
    const ids = pool.models.map(m => m.id);
    if (new Set(ids).size !== ids.length) throw new Error(pool.name + ': id duplikat');
  }
});

/* ---------- LIVENESS: resolveModel tidak pernah throw untuk input aneh ---------- */
check('live', 'resolveModel tidak throw untuk input ekstrem', () => {
  const weird = ['', '   ', ':', 'a:', ':b', null, undefined, 0, 42, {}, [], 'x'.repeat(500), 'poolA:' + 'm'.repeat(200), 'a:b:c:d:e', '<pool>:<modelId>'];
  for (const w of weird) {
    const r = resolveModel(pools, w); // tidak boleh melempar
    if (r !== null && (typeof r !== 'object' || !r.pool || !('model' in r))) throw new Error('bentuk hasil aneh untuk ' + String(w));
  }
  eq(resolveModel(null, 'poolA'), null, 'pools null → null');
  eq(resolveModel({}, 'poolA'), null, 'pools kosong → null');
});

console.log(`\n=== resolution: ${pass} PASS, ${fail} FAIL (level: sampled, fungsi asli resolveModel/normalizePool) ===`);
if (fail) {
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
