// lib/settings.js — settings.json lokal: peta token akses /v1 per CLI (atribusi pemakaian).
// Format: { tokens: { default, kilo, opencode, ... }, apiToken }
// apiToken adalah cermin tokens.default untuk kompatibilitas mundur (file lama hanya punya apiToken).
// Setiap tulis membuat backup ter-rotasi (lihat lib/backup.js).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { backupFile } = require('./backup');

const CLIENT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

function newToken() {
  return 'ir-' + crypto.randomBytes(24).toString('hex');
}

function cleanClient(client) {
  const id = String(client || 'default').trim();
  return CLIENT_ID_RE.test(id) ? id : 'default';
}

function isValidClientId(client) {
  return typeof client === 'string' && CLIENT_ID_RE.test(client.trim());
}

function tokenMatches(expected, provided) {
  if (!expected || !provided) return false;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(provided));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Harga per model (USD per 1 juta token): { "nama model": { prompt, completion } }.
// Format longgar: angka polos = harga sama untuk prompt & completion; nilai invalid → 0.
function normalizePricing(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const model = String(k || '').trim().slice(0, 120);
    if (!model) continue;
    let prompt = NaN;
    let completion = NaN;
    if (typeof v === 'number') { prompt = v; completion = v; }
    else if (v && typeof v === 'object') { prompt = Number(v.prompt); completion = Number(v.completion); }
    if (!Number.isFinite(prompt) || prompt < 0) prompt = 0;
    if (!Number.isFinite(completion) || completion < 0) completion = 0;
    out[model] = { prompt: Math.round(prompt * 1e6) / 1e6, completion: Math.round(completion * 1e6) / 1e6 };
  }
  return out;
}

function createSettings(filePath, opts = {}) {
  const maxBackups = Math.max(1, Number(opts.maxBackups) || 5);
  // Cache isi file berdasarkan mtime+size supaya /v1 tidak membaca disk tiap request.
  // Edit eksternal (mtime/size berubah) otomatis terbaca ulang.
  let cache = null; // { key, data }

  function statKey() {
    try {
      const st = fs.statSync(filePath);
      return st.mtimeMs + ':' + st.size;
    } catch (e) {
      return null;
    }
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function write(data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    backupFile(filePath, maxBackups);
    const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(tmp, filePath);
    cache = { key: statKey(), data: clone(data) };
  }

  function backupCorrupt() {
    try {
      if (!fs.existsSync(filePath)) return;
      const dest = filePath + '.corrupt-' + Date.now();
      fs.copyFileSync(filePath, dest);
      console.warn('[settings] file rusak/tidak valid, backup ke ' + dest);
    } catch (e) { /* backup gagal tidak boleh menghalangi start */ }
  }

  function loadRaw() {
    const key = statKey();
    if (key === null) { cache = null; return {}; }
    if (cache && cache.key === key) return clone(cache.data);
    let raw = {};
    try {
      const text = fs.readFileSync(filePath, 'utf8');
      if (text.trim()) {
        raw = JSON.parse(text);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('bukan objek JSON');
      }
    } catch (e) {
      backupCorrupt();
      raw = {};
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
    cache = { key, data: clone(raw) };
    return clone(raw);
  }

  function normalize(raw) {
    const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const legacy = typeof data.apiToken === 'string' ? data.apiToken.trim() : '';
    const tokens = {};
    if (data.tokens && typeof data.tokens === 'object' && !Array.isArray(data.tokens)) {
      for (const [k, v] of Object.entries(data.tokens)) {
        const id = cleanClient(k);
        if (typeof v === 'string' && v.trim()) tokens[id] = v.trim();
      }
    }
    // Migrasi format lama: apiToken tunggal menjadi tokens.default.
    if (!tokens.default && legacy) tokens.default = legacy;
    return { data, tokens, legacy };
  }

  function read() {
    const raw = loadRaw();
    const { data, tokens } = normalize(raw);
    let dirty = false;
    if (!tokens.default) { tokens.default = newToken(); dirty = true; }
    // Pastikan semua token valid unik secara bentuk dan apiToken selalu mencerminkan default.
    data.tokens = tokens;
    if (data.apiToken !== tokens.default) { data.apiToken = tokens.default; dirty = true; }
    // Normalisasi pricing hanya bila field sudah ada (install baru tetap bersih/kosong).
    if (data.pricing !== undefined) {
      const pricing = normalizePricing(data.pricing);
      if (JSON.stringify(data.pricing) !== JSON.stringify(pricing)) { data.pricing = pricing; dirty = true; }
    }
    if (dirty) write(data);
    return data;
  }

  function tokensMap() {
    const data = read();
    return { ...data.tokens };
  }

  function tokenFor(client) {
    return read().tokens[cleanClient(client)] || '';
  }

  // Pastikan token untuk client tertentu ada; buat dan simpan kalau belum.
  function ensureToken(client) {
    const id = cleanClient(client);
    const data = read();
    if (!data.tokens[id]) {
      data.tokens[id] = newToken();
      write(data);
      return data.tokens[id];
    }
    return data.tokens[id];
  }

  function rotateToken(client) {
    const id = cleanClient(client);
    const data = read();
    data.tokens[id] = newToken();
    if (id === 'default') data.apiToken = data.tokens.default;
    write(data);
    return { client: id, token: data.tokens[id] };
  }

  // Cari client pemilik token yang dikirim; null kalau tidak ada yang cocok.
  function matchToken(provided) {
    if (!provided) return null;
    const data = read();
    for (const [client, expected] of Object.entries(data.tokens)) {
      if (tokenMatches(expected, provided)) return client;
    }
    return null;
  }

  // Peta harga (USD per 1M token) untuk estimasi biaya & penegakan budget pool.
  function pricingMap() {
    return normalizePricing(read().pricing);
  }

  function setPricing(raw) {
    const data = read();
    data.pricing = normalizePricing(raw);
    write(data);
    return { ...data.pricing };
  }

  return { filePath, read, write, tokensMap, tokenFor, ensureToken, rotateToken, matchToken, pricingMap, setPricing };
}

module.exports = { createSettings, newToken, tokenMatches, cleanClient, isValidClientId, normalizePricing };
