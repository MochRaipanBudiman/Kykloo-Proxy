// lib/store.js — penyimpanan pools.json: normalisasi, baca, tulis atomic, mutasi sinkron.
// Setiap tulis membuat backup ter-rotasi (lihat lib/backup.js) supaya data tidak hilang.
const fs = require('fs');
const path = require('path');
const { backupFile } = require('./backup');

function normalizeKey(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const value = typeof raw === 'string' ? raw.trim() : String(src.value || '').trim();
  if (!value) return null;
  return {
    value,
    used: Number(src.used) || 0,
    cooldownUntil: Number(src.cooldownUntil) || 0,
    lastError: String(src.lastError || ''),
    lastErrorCode: String(src.lastErrorCode || ''),
    lastUsedAt: Number(src.lastUsedAt) || 0,
    lastTestedAt: Number(src.lastTestedAt) || 0,
    addedAt: Number(src.addedAt) || Date.now(),
    // Override per-key untuk pool "mix": tiap key bisa menunjuk model/endpoint/sumber berbeda,
    // sehingga round-robin antar key = bagi beban antar model (Collab/Mixing).
    model: String(src.model || '').trim(),
    baseURL: String(src.baseURL || '').trim(),
    source: String(src.source || '').trim()
  };
}

function normalizeSplit(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const strategy = ['parallel', 'decompose'].includes(src.strategy) ? src.strategy : 'parallel';
  const retryNum = Number(src.retry);
  const retry = Number.isFinite(retryNum) ? Math.max(0, Math.min(5, Math.round(retryNum))) : 1;
  const node = (n) => {
    const s = n && typeof n === 'object' ? n : {};
    return {
      model: String(s.model || '').trim(),
      baseURL: String(s.baseURL || '').trim(),
      apiKey: String(s.apiKey || '').trim()
    };
  };
  return { strategy, retry, planner: node(src.planner), merge: node(src.merge) };
}

// Satu entri model dalam pool multi-model:
// id = segmen ID setelah "<pool>:" yang dibaca CLI; model = ID model upstream;
// baseURL = override opsional (kosong = pakai baseURL pool). Entri boleh string polos.
function normalizeModel(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const rawId = typeof raw === 'string' ? raw : String(s.id || '');
  const rawModel = typeof raw === 'string' ? raw : String(s.model || s.id || '');
  const id = rawId.trim();
  const model = rawModel.trim();
  const baseURL = String(s.baseURL || '').trim();
  if (!id && !model) return null;
  return { id: id || model, model: model || id, baseURL };
}

// Daftar model efektif sebuah pool — sumber kebenaran tunggal untuk routing & UI.
// Pool lama tanpa `models[]` diturunkan dari field `model` tunggal (kompat mundur).
function poolModels(pool) {
  const src = pool && typeof pool === 'object' ? pool : {};
  if (Array.isArray(src.models) && src.models.length) return src.models;
  const single = String(src.model || src.name || '').trim();
  return single ? [{ id: single, model: single, baseURL: '' }] : [];
}

// Budget pool (opsional): batas belanja (USD) per periode.
// limit = angka > 0; period = 'daily' | 'monthly' (default monthly); currency default 'USD'.
// Input invalid / tidak ada → null (tanpa budget).
function normalizeBudget(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const limit = Number(src.limit);
  if (!Number.isFinite(limit) || limit <= 0) return null;
  const period = ['daily', 'monthly'].includes(src.period) ? src.period : 'monthly';
  const currency = (String(src.currency || '').trim() || 'USD').slice(0, 8);
  return { limit: Math.round(limit * 1e6) / 1e6, period, currency };
}

function normalizePool(name, raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const seen = new Set();
  const keys = [];
  const list = Array.isArray(src.keys) ? src.keys : [];
  for (const entry of list) {
    const k = normalizeKey(entry);
    if (k && !seen.has(k.value)) { seen.add(k.value); keys.push(k); }
  }
  // Pool multi-model: `models[]` = daftar model yang berbagi keys pool.
  // id duplikat dalam satu pool diambil yang pertama; entri tanpa id/model dilewati.
  const seenM = new Set();
  const models = [];
  const modelsRaw = Array.isArray(src.models) ? src.models : [];
  for (const entry of modelsRaw) {
    const m = normalizeModel(entry);
    if (m && !seenM.has(m.id)) { seenM.add(m.id); models.push(m); }
  }
  if (!models.length) {
    // Kompat mundur: tanpa models[] → satu model dari field `model` (atau nama pool).
    const single = String(src.model || '').trim() || String(name).trim();
    if (single) models.push({ id: single, model: single, baseURL: '' });
  }
  const type = ['mix', 'split'].includes(src.type) ? src.type : 'single';
  return {
    name: String(name),
    type,                                        // 'single' | 'mix' | 'split'
    source: String(src.source || '').trim(),     // label app/sumber untuk grouping model
    baseURL: String(src.baseURL || '').trim(),
    model: models.length ? models[0].model : '', // cermin models[0].model (kompat pembaca lama)
    models,                                      // multi-model: satu pool N model berbagi keys
    split: normalizeSplit(src.split),            // konfigurasi orchestrator (dipakai saat type 'split')
    budget: normalizeBudget(src.budget),         // batas belanja USD per periode (null = tanpa budget)
    keys
  };
}

function createPoolStore(filePath, opts = {}) {
  const maxBackups = Math.max(1, Number(opts.maxBackups) || 5);
  function write(data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    backupFile(filePath, maxBackups);
    const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(tmp, filePath);
  }

  function read() {
    if (!fs.existsSync(filePath)) {
      write({ pools: {} });
      return { pools: {} };
    }
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (e) {
      throw new Error('pools.json tidak valid: ' + e.message);
    }
    const pools = {};
    const src = raw && typeof raw.pools === 'object' && raw.pools ? raw.pools : {};
    for (const [name, pool] of Object.entries(src)) pools[name] = normalizePool(name, pool);
    return { pools };
  }

  // Baca-ubah-tulis sinkron dalam satu tick: tidak ada await di dalam fn(),
  // jadi antar request di proses ini tidak ada snapshot basi yang saling menimpa.
  function mutate(fn) {
    const data = read();
    const result = fn(data);
    write(data);
    return result;
  }

  return { filePath, read, write, mutate };
}

module.exports = { createPoolStore, normalizeKey, normalizePool, normalizeSplit, normalizeModel, normalizeBudget, poolModels };
