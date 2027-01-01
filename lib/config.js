// lib/config.js — konfigurasi terpusat + validasi fail-fast (zero-dep).
// Membaca .env / .env.<NODE_ENV> bila ada (tidak menimpa env yang sudah ada),
// memvalidasi nilai, dan mengekspos satu objek config untuk server & proxy.
const fs = require('fs');
const path = require('path');

function parseEnvLine(line) {
  const s = String(line || '').trim();
  if (!s || s.startsWith('#')) return null;
  const eq = s.indexOf('=');
  if (eq < 1) return null;
  const key = s.slice(0, eq).trim();
  let val = s.slice(eq + 1).trim();
  // Buang quote pembungkus; dukung kutip ganda/tunggal.
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1);
  }
  if (!key) return null;
  return { key, val };
}

// Muat file env ke process.env TANPA menimpa variabel yang sudah diset.
// Mengembalikan SEMUA key yang diparse dari file (terlepas terapan atau tidak),
// supaya daftar file yang dimuat akurat untuk logging/test.
function loadEnvFile(filePath) {
  const loaded = [];
  try {
    if (!filePath || !fs.existsSync(filePath)) return loaded;
    const text = fs.readFileSync(filePath, 'utf8');
    for (const line of text.split('\n')) {
      const parsed = parseEnvLine(line);
      if (!parsed) continue;
      loaded.push(parsed.key);
      if (process.env[parsed.key] === undefined) {
        process.env[parsed.key] = parsed.val;
      }
    }
  } catch (e) { /* env file rusak tidak boleh menghentikan start */ }
  return loaded;
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// Angka dari env: pakai fallback bila kosong; NaN bila nilai rusak (agar
// validasi fail-fast bisa menangkapnya, bukan diam-diam memakai default).
function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const n = Number(String(raw).trim());
  return Number.isFinite(n) ? n : NaN;
}

function bool(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

// Nilai trust proxy untuk Express: 'true'/'1'/'yes'/'on' → boolean true,
// 'false' dst → false, selain itu dilewatkan apa adanya ('loopback', IP,
// subnet, daftar koma) — Express/proxy-addr yang memparse. String 'true'
// mentah akan dianggap IP oleh proxy-addr dan melempar TypeError.
function trustProxyValue() {
  const raw = String(process.env.TRUST_PROXY || '').trim();
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(lower)) return true;
  if (['false', '0', 'no', 'off'].includes(lower)) return false;
  return raw;
}

function isHttpUrl(v) {
  try { const u = new URL(v); return u.protocol === 'http:' || u.protocol === 'https:'; }
  catch (e) { return false; }
}

// Baca & validasi konfigurasi. Melempar Error bila ada nilai wajib yang tidak waras
// (fail-fast lebih baik daripada crash misterius saat request pertama).
function loadConfig(opts = {}) {
  const root = opts.root || path.join(__dirname, '..');
  const envName = String(process.env.NODE_ENV || 'development').trim().toLowerCase();
  const envFiles = [
    path.join(root, '.env'),
    path.join(root, '.env.' + envName)
  ];
  const loadedFiles = [];
  for (const f of envFiles) {
    const loaded = loadEnvFile(f);
    if (loaded.length) loadedFiles.push(path.basename(f));
  }

  const PORT = intEnv('PORT', 27110);
  const PROXY_PORT = intEnv('PROXY_PORT', intEnv('PORT', 4000));
  const HOST = String(process.env.HOST || '127.0.0.1').trim();
  const errors = [];

  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) errors.push('PORT harus integer 1-65535');
  if (!Number.isInteger(PROXY_PORT) || PROXY_PORT < 1 || PROXY_PORT > 65535) errors.push('PROXY_PORT harus integer 1-65535');
  if (!['development', 'production', 'test'].includes(envName)) {
    // NODE_ENV tak dikenal tidak fatal — catat sebagai peringatan saja.
  }
  const publicUrl = String(process.env.PUBLIC_URL || process.env.GATEWAY_URL || '').trim().replace(/\/+$/, '');
  if (publicUrl && !isHttpUrl(publicUrl)) errors.push('PUBLIC_URL harus diawali http:// atau https://');
  const updateApiUrl = String(process.env.UPDATE_API_URL || 'https://api.github.com').trim().replace(/\/+$/, '');
  if (!isHttpUrl(updateApiUrl)) errors.push('UPDATE_API_URL harus diawali http:// atau https://');
  const updateRepo = String(process.env.UPDATE_REPO || 'MochRaipanBudiman/Kykloo-Proxy').trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(updateRepo)) errors.push('UPDATE_REPO harus format owner/repo');

  // TLS opsional: bila path diisi, file harus benar-benar ada (fail-fast).
  const sslKeyPath = String(process.env.SSL_KEY_PATH || '').trim();
  const sslCertPath = String(process.env.SSL_CERT_PATH || '').trim();
  if ((sslKeyPath || sslCertPath) && !(sslKeyPath && sslCertPath)) {
    errors.push('SSL_KEY_PATH dan SSL_CERT_PATH harus diisi berpasangan');
  }
  if (sslKeyPath && !fs.existsSync(sslKeyPath)) errors.push('SSL_KEY_PATH tidak ditemukan: ' + sslKeyPath);
  if (sslCertPath && !fs.existsSync(sslCertPath)) errors.push('SSL_CERT_PATH tidak ditemukan: ' + sslCertPath);

  const config = {
    envName,
    envFilesLoaded: loadedFiles,
    port: PORT,
    proxyPort: PROXY_PORT,
    host: HOST,
    publicUrl,
    // Trust proxy (reverse proxy): undefined = tidak diset (listen langsung).
    // Mis. true ('true'/'1'), 'loopback', atau '10.0.0.1,10.0.0.2'.
    trustProxy: trustProxyValue(),
    // Logging
    logFormat: ['json', 'text'].includes(String(process.env.LOG_FORMAT || '').toLowerCase())
      ? String(process.env.LOG_FORMAT).toLowerCase()
      : (envName === 'production' ? 'json' : 'text'),
    logRequests: bool(process.env.LOG_REQUESTS, envName === 'production'),
    // Rate limiting
    rateLimitEnabled: bool(process.env.RATE_LIMIT_ENABLED, true),
    rateLimitWindowMs: Math.max(1000, num(process.env.RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000)),
    rateLimitMax: Math.max(1, num(process.env.RATE_LIMIT_MAX, 1000)),
    rateLimitGateMax: Math.max(1, num(process.env.RATE_LIMIT_GATE_MAX, 6000)),
    // TLS opsional
    sslKeyPath,
    sslCertPath,
    // Backup
    backupMax: Math.max(1, num(process.env.BACKUP_MAX, 5)),
    // Timeout
    upstreamTimeoutMs: Math.max(1000, num(process.env.UPSTREAM_TIMEOUT_MS, 120 * 1000)),
    testTimeoutMs: Math.max(1000, num(process.env.TEST_TIMEOUT_MS, 15 * 1000)),
    cooldownMs: Math.max(1000, num(process.env.COOLDOWN_MS, 60 * 1000)),
    // Auto key-health: test key terjadwal per pool (GET <baseURL>/models)
    keyHealthEnabled: bool(process.env.KEY_HEALTH_ENABLED, true),
    keyHealthIntervalMs: Math.max(1000, num(process.env.KEY_HEALTH_INTERVAL_MS, 15 * 60 * 1000)),
    // Notifikasi update aplikasi (GitHub Releases)
    updateCheckEnabled: bool(process.env.UPDATE_CHECK_ENABLED, true),
    updateCheckIntervalMs: Math.max(1000, num(process.env.UPDATE_CHECK_INTERVAL_MS, 24 * 60 * 60 * 1000)),
    updateCheckTimeoutMs: Math.max(500, num(process.env.UPDATE_CHECK_TIMEOUT_MS, 8 * 1000)),
    updateApiUrl,
    updateRepo
  };

  if (errors.length) {
    const err = new Error('konfigurasi tidak valid: ' + errors.join('; '));
    err.configErrors = errors;
    throw err;
  }
  return config;
}

module.exports = { loadConfig, loadEnvFile, parseEnvLine };