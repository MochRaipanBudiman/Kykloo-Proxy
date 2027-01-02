// lib/update.js — pengecekan rilis GitHub + updater aman (zero-dep).
// Fitur:
//  - semver ringan (parse / compare / isNewer)
//  - fetchLatestRelease dari GitHub Releases API
//  - ekstrak .tar.gz bawaan (zlib) tanpa dependency tambahan
//  - applyRelease: unduh → staging → backup → pasang file → rollback bila gagal
//  - data konfigurasi user (pools/settings/usage/.env/backup/log/pid) tidak pernah ditimpa
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const DEFAULT_REPO = 'MochRaipanBudiman/Kykloo-Proxy';
const DEFAULT_API_URL = 'https://api.github.com';
const UPDATE_RESULT_FILE = 'kykloo-update-result.json';
const UPDATE_LOCK_FILE = 'kykloo-update.lock';
const MAX_TARBALL_BYTES = 50 * 1024 * 1024;

/* ---------------- semver ---------------- */

function parseVersion(raw) {
  const m = String(raw == null ? '' : raw).trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : []
  };
}

function versionString(parsed) {
  if (!parsed) return '';
  return parsed.major + '.' + parsed.minor + '.' + parsed.patch + (parsed.prerelease.length ? '-' + parsed.prerelease.join('.') : '');
}

function normalizeVersion(raw) {
  const p = parseVersion(raw);
  return p ? versionString(p) : String(raw == null ? '' : raw).trim().replace(/^v/i, '');
}

function comparePrerelease(a, b) {
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1; // release > prerelease
  if (!b.length) return -1;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d) return d < 0 ? -1 : 1;
    } else if (xn !== yn) {
      return xn ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

// compareVersions(a, b): -1 bila a<b, 0 sama, 1 bila a>b; null bila tidak valid.
function compareVersions(a, b) {
  const pa = typeof a === 'string' ? parseVersion(a) : a;
  const pb = typeof b === 'string' ? parseVersion(b) : b;
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  return comparePrerelease(pa.prerelease, pb.prerelease);
}

function isNewerVersion(latest, current) {
  const c = compareVersions(latest, current);
  return c === 1;
}

/* ---------------- GitHub release ---------------- */

function apiBase(apiUrl) {
  return String(apiUrl || DEFAULT_API_URL).trim().replace(/\/+$/, '');
}

function makeTimeoutSignal(timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, Number(timeoutMs) || 8000));
  if (timer && typeof timer.unref === 'function') timer.unref();
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

async function fetchLatestRelease(opts = {}) {
  const fetchImpl = opts.fetchImpl || global.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('fetch tidak tersedia (butuh Node.js 18+)');
  const repo = opts.repo || DEFAULT_REPO;
  const url = apiBase(opts.apiUrl) + '/repos/' + repo + '/releases/latest';
  const { signal, clear } = makeTimeoutSignal(opts.timeoutMs || 8000);
  try {
    const res = await fetchImpl(url, {
      headers: {
        'User-Agent': 'kykloo/' + (opts.appVersion || '0'),
        'Accept': 'application/vnd.github+json'
      },
      signal
    });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 160); } catch (e) { /* abaikan */ }
      const err = new Error('GitHub API HTTP ' + res.status + (detail ? ': ' + detail : ''));
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const rawTag = String(data && data.tag_name || '').trim();
    const parsed = parseVersion(rawTag);
    if (!parsed) throw new Error('tag rilis tidak valid: ' + (rawTag || '(kosong)'));
    const version = versionString(parsed);
    const tag = rawTag.startsWith('v') ? rawTag : 'v' + version;
    return {
      tag,
      version,
      name: String(data.name || tag),
      url: String(data.html_url || ('https://github.com/' + repo + '/releases/tag/' + tag)),
      publishedAt: data.published_at || null,
      tarballUrl: String(data.tarball_url || (apiBase(opts.apiUrl) + '/repos/' + repo + '/tarball/' + tag)),
      body: String(data.body || '')
    };
  } catch (e) {
    if (e && (e.name === 'AbortError' || e.code === 'ABORT_ERR')) {
      const err = new Error('cek update timeout setelah ' + (opts.timeoutMs || 8000) + 'ms');
      err.code = 'ETIMEDOUT';
      throw err;
    }
    throw e;
  } finally {
    clear();
  }
}

/* ---------------- tar.gz extraction (zero-dep) ---------------- */

function readCString(buf, start, len) {
  const end = buf.indexOf(0, start);
  const stop = end >= 0 && end < start + len ? end : start + len;
  return buf.slice(start, stop).toString('utf8');
}

function tarNumber(buf, start, len) {
  const raw = buf.slice(start, start + len).toString('ascii').replace(/\0/g, '').trim();
  if (!raw) return 0;
  const n = parseInt(raw, raw[0] === '0' ? 8 : 8);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function safeRelativePath(name) {
  const parts = String(name || '').replace(/\\/g, '/').split('/').filter(p => p && p !== '.');
  if (!parts.length) return '';
  if (parts.some(p => p === '..')) throw new Error('path tar tidak aman: ' + name);
  return parts.join('/');
}

// extractTarGz(buffer, destDir) → daftar file { rel, mode } yang diekstrak.
// Tarball GitHub punya satu folder akar (repo-sha) yang dibuang di sini.
function extractTarGz(buffer, destDir) {
  const dest = path.resolve(destDir);
  fs.mkdirSync(dest, { recursive: true });
  let tar;
  try { tar = zlib.gunzipSync(buffer); }
  catch (e) { throw new Error('gagal mengekstrak arsip rilis: ' + (e && e.message || e)); }
  const extracted = [];
  let offset = 0;
  let pendingName = null;
  while (offset + 512 <= tar.length) {
    const header = tar.slice(offset, offset + 512);
    // Blok nol = akhir arsip.
    if (header.every(b => b === 0)) break;
    const nameField = readCString(header, 0, 100);
    const size = tarNumber(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0);
    const prefix = header.slice(257, 262).toString('ascii') === 'ustar' ? readCString(header, 345, 155) : '';
    const fullName = pendingName || (prefix ? prefix + '/' + nameField : nameField);
    pendingName = null;
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new Error('arsip rilis terpotong');
    const data = tar.slice(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (type === 'L') { // GNU longname
      pendingName = readCString(data, 0, data.length);
      continue;
    }
    if (type === 'x' || type === 'g' || type === 'K') continue; // PAX / metadata
    if (type === '0' || type === '\0') {
      const raw = safeRelativePath(fullName);
      if (!raw) continue;
      const parts = raw.split('/');
      if (parts.length < 2) continue; // file di akar arsip luar folder repo → skip
      const rel = parts.slice(1).join('/');
      if (!rel) continue;
      const out = path.join(dest, ...rel.split('/'));
      if (!path.resolve(out).startsWith(dest + path.sep)) throw new Error('path tar keluar folder: ' + fullName);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, data);
      const mode = (tarNumber(header, 100, 8) & 0o777) || 0o644;
      try { fs.chmodSync(out, mode); } catch (e) { /* mode opsional di Windows */ }
      extracted.push({ rel, mode });
    } else if (type === '5') {
      const raw = safeRelativePath(fullName);
      if (!raw) continue;
      const parts = raw.split('/');
      const rel = parts.length >= 2 ? parts.slice(1).join('/') : '';
      if (rel) fs.mkdirSync(path.join(dest, ...rel.split('/')), { recursive: true });
    }
  }
  return extracted;
}

function walkFiles(dir, base = dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const ent of entries) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(abs, base, out);
    else if (ent.isFile()) out.push({ abs, rel: path.relative(base, abs).split(path.sep).join('/') });
  }
  return out;
}

/* ---------------- perlindungan data user ---------------- */

const PROTECTED_BASENAMES = new Set([
  'pools.json', 'settings.json', 'usage.jsonl', 'usage.jsonl.1',
  'kykloo.log', 'kykloo.pid', UPDATE_RESULT_FILE, UPDATE_LOCK_FILE
]);

// File runtime yang SAH berubah selama server berjalan: log (server terus menulis),
// pid, lock update, dan hasil update. Tetap tidak boleh ditimpa rilis, tetapi TIDAK
// diverifikasi checksum saat update — dulu checksum kykloo.log berubah di tengah
// proses sehingga update gagal dengan PROTECTED_CHANGED palsu.
const VOLATILE_BASENAMES = new Set(['kykloo.log', 'kykloo.pid', UPDATE_RESULT_FILE, UPDATE_LOCK_FILE]);

function isVolatileRel(rel) {
  const norm = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return false;
  const parts = norm.split('/');
  const base = parts[parts.length - 1];
  if (VOLATILE_BASENAMES.has(base)) return true;
  if (/\.log$/.test(base) || /\.pid$/.test(base)) return true;
  if (base.startsWith('.kykloo-update')) return true;
  return false;
}

function isProtectedRel(rel, extraRel = []) {
  const norm = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return false;
  if (extraRel.includes(norm)) return true;
  const parts = norm.split('/');
  if (parts.includes('node_modules') || parts.includes('.git')) return true;
  const base = parts[parts.length - 1];
  if (PROTECTED_BASENAMES.has(base)) return true;
  if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) return true;
  if (/\.bak($|-)/.test(base) || /\.corrupt-/.test(base) || /\.tmp-/.test(base) || /\.log$/.test(base)) return true;
  if (base.startsWith('.kykloo-update')) return true;
  return false;
}

function protectedRelSet(root, protectedAbs = []) {
  const set = [];
  for (const abs of protectedAbs || []) {
    if (!abs) continue;
    const rel = path.relative(root, path.resolve(String(abs)));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) set.push(rel.split(path.sep).join('/'));
  }
  return set;
}

function sha256File(filePath) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(filePath));
  return h.digest('hex');
}

function collectProtectedFiles(root, protectedAbs = []) {
  const extraRel = protectedRelSet(root, protectedAbs);
  const files = [];
  const walk = (dir, relPrefix) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const rel = relPrefix ? relPrefix + '/' + ent.name : ent.name;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs, rel);
      else if (ent.isFile() && isProtectedRel(rel, extraRel)) files.push(rel);
    }
  };
  walk(root, '');
  return files;
}

function copyFilePreserveMode(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  try { fs.chmodSync(dest, fs.statSync(src).mode & 0o777); } catch (e) { /* abaikan */ }
}

/* ---------------- apply staged files ---------------- */

function readJsonSafe(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch (e) { return null; }
}

function depsSignature(pkg) {
  if (!pkg || typeof pkg !== 'object') return '';
  const pick = {};
  for (const k of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    if (pkg[k] && typeof pkg[k] === 'object') {
      pick[k] = Object.keys(pkg[k]).sort().map(n => [n, pkg[k][n]]);
    }
  }
  return JSON.stringify(pick);
}

function runNpmInstall(root, opts = {}) {
  const npmBin = opts.npmBin || (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const args = ['install', '--omit=dev', '--no-audit', '--no-fund'];
  const timeoutMs = Math.max(10000, Number(opts.npmTimeoutMs) || 180000);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(npmBin, args, {
        cwd: root,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: process.platform === 'win32'
      });
    } catch (e) { reject(new Error('gagal menjalankan npm install: ' + (e && e.message || e))); return; }
    let out = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) { /* abaikan */ }
      reject(new Error('npm install timeout setelah ' + timeoutMs + 'ms'));
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    child.stdout.on('data', d => { out += String(d); if (out.length > 4000) out = out.slice(-4000); });
    child.stderr.on('data', d => { out += String(d); if (out.length > 4000) out = out.slice(-4000); });
    child.on('error', (e) => { clearTimeout(timer); reject(new Error('gagal menjalankan npm install: ' + e.message)); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ ok: true, output: out });
      else reject(new Error('npm install gagal (exit ' + code + ')' + (out.trim() ? ': ' + out.trim().slice(-300) : '')));
    });
  });
}

function writeFileAtomic(dest, data, mode) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(tmp, data);
  if (mode) { try { fs.chmodSync(tmp, mode); } catch (e) { /* abaikan */ } }
  try {
    fs.renameSync(tmp, dest);
  } catch (e) {
    // Windows kadang menolak rename menimpa file yang sedang ada.
    try { fs.unlinkSync(dest); } catch (_) { /* abaikan */ }
    fs.renameSync(tmp, dest);
  }
}

// applyStagedUpdate — pasang isi stageDir ke root dengan backup/rollback.
// File yang dilindungi (data user) tidak pernah ditulis; checksum diverifikasi.
async function applyStagedUpdate(opts = {}) {
  const root = path.resolve(opts.root);
  const stageDir = path.resolve(opts.stageDir);
  const targetVersion = normalizeVersion(opts.targetVersion || '');
  const stagePkgPath = path.join(stageDir, 'package.json');
  const stagePkg = readJsonSafe(stagePkgPath);
  if (!stagePkg || typeof stagePkg !== 'object') throw new Error('paket rilis tidak valid: package.json tidak ditemukan');
  if (targetVersion && normalizeVersion(stagePkg.version) !== targetVersion) {
    throw new Error('versi rilis tidak cocok: package.json ' + stagePkg.version + ' vs target ' + targetVersion);
  }

  const extraRel = protectedRelSet(root, opts.protectedAbs || []);
  const stageFiles = walkFiles(stageDir).filter(f => !isProtectedRel(f.rel, extraRel));
  if (!stageFiles.some(f => f.rel === 'package.json')) throw new Error('paket rilis tidak berisi package.json');
  if (stageFiles.length > 5000) throw new Error('terlalu banyak file dalam paket rilis (' + stageFiles.length + ')');

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kykloo-update-backup-'));
  const codeBackup = path.join(work, 'code');
  const dataBackup = path.join(work, 'data');
  const existed = new Set();
  try {
    // 1) Backup file kode lama yang akan ditimpa (untuk rollback).
    for (const f of stageFiles) {
      const dest = path.join(root, ...f.rel.split('/'));
      if (!path.resolve(dest).startsWith(root + path.sep)) throw new Error('path rilis tidak aman: ' + f.rel);
      if (fs.existsSync(dest) && fs.statSync(dest).isFile()) {
        existed.add(f.rel);
        copyFilePreserveMode(dest, path.join(codeBackup, ...f.rel.split('/')));
      }
    }

    // 2) Backup + checksum data user yang dilindungi.
    // File runtime volatil (log/pid/lock/hasil update) dikecualikan: isinya sah
    // berubah selama server berjalan sehingga tidak boleh jadi patokan checksum.
    const protectedFiles = collectProtectedFiles(root, opts.protectedAbs || []).filter(rel => !isVolatileRel(rel));
    const protectedSums = new Map();
    for (const rel of protectedFiles) {
      const src = path.join(root, ...rel.split('/'));
      copyFilePreserveMode(src, path.join(dataBackup, ...rel.split('/')));
      protectedSums.set(rel, sha256File(src));
    }

    const verifyProtected = () => {
      const changed = [];
      for (const [rel, sum] of protectedSums) {
        const abs = path.join(root, ...rel.split('/'));
        if (!fs.existsSync(abs) || sha256File(abs) !== sum) changed.push(rel);
      }
      if (!changed.length) return;
      // Pulihkan dari backup (harusnya tidak pernah terjadi karena filter).
      for (const rel of protectedFiles) {
        const abs = path.join(root, ...rel.split('/'));
        copyFilePreserveMode(path.join(dataBackup, ...rel.split('/')), abs);
      }
      const err = new Error('data konfigurasi berubah saat update — dipulihkan otomatis: ' + changed.join(', '));
      err.code = 'PROTECTED_CHANGED';
      throw err;
    };

    const oldPkg = readJsonSafe(path.join(root, 'package.json'));
    const depsChanged = depsSignature(oldPkg) !== depsSignature(stagePkg);
    const rollback = () => {
      // Pulihkan data user dulu, lalu file kode lama.
      for (const rel of protectedFiles) {
        try {
          const src = path.join(dataBackup, ...rel.split('/'));
          if (fs.existsSync(src)) copyFilePreserveMode(src, path.join(root, ...rel.split('/')));
        } catch (e) { /* upaya terbaik */ }
      }
      for (const f of stageFiles) {
        try {
          const dest = path.join(root, ...f.rel.split('/'));
          if (existed.has(f.rel)) {
            copyFilePreserveMode(path.join(codeBackup, ...f.rel.split('/')), dest);
          } else if (fs.existsSync(dest)) {
            fs.unlinkSync(dest);
          }
        } catch (e) { /* upaya terbaik */ }
      }
    };

    try {
      // 3) Pasang file rilis satu per satu secara atomik.
      for (const f of stageFiles) {
        const dest = path.join(root, ...f.rel.split('/'));
        const buf = fs.readFileSync(f.abs);
        let mode = 0o644;
        try { mode = fs.statSync(f.abs).mode & 0o777; } catch (e) { /* abaikan */ }
        writeFileAtomic(dest, buf, mode);
      }
      if (opts.log) opts.log.info ? opts.log.info('update files applied', { files: stageFiles.length }) : opts.log('update files applied: ' + stageFiles.length);

      // 4) Data user wajib identik setelah penyalinan.
      verifyProtected();

      // 5) Dependency berubah → install dependency di folder aplikasi (bukan data).
      if (depsChanged && opts.runInstall !== false) {
        if (opts.log) opts.log.info ? opts.log.info('update installing dependencies') : opts.log('update installing dependencies');
        await runNpmInstall(root, { npmBin: opts.npmBin, npmTimeoutMs: opts.npmTimeoutMs });
      }

      // 6) Verifikasi akhir data user (termasuk setelah npm install).
      verifyProtected();

      return {
        ok: true,
        fromVersion: opts.currentVersion || (oldPkg && oldPkg.version) || null,
        toVersion: normalizeVersion(stagePkg.version),
        updatedFiles: stageFiles.length,
        depsChanged,
        protectedFiles: protectedFiles.length
      };
    } catch (e) {
      rollback();
      throw e;
    }
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) { /* abaikan */ }
  }
}

/* ---------------- lock & result ---------------- */

function readUpdateResult(root) {
  const p = path.join(root, UPDATE_RESULT_FILE);
  const data = readJsonSafe(p);
  return data && typeof data === 'object' ? data : null;
}

function writeUpdateResult(root, result) {
  try {
    const p = path.join(root, UPDATE_RESULT_FILE);
    writeFileAtomic(p, JSON.stringify(result, null, 2) + '\n');
  } catch (e) { /* status file bukan hal fatal */ }
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; }
  catch (e) { return e && e.code === 'EPERM'; }
}

function acquireUpdateLock(root, owner = process.pid) {
  const lockPath = path.join(root, UPDATE_LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: owner, at: new Date().toISOString() }) + '\n');
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let info = null;
      try { info = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch (_) { info = null; }
      if (info && isPidAlive(info.pid)) {
        const err = new Error('update lain sedang berjalan (pid ' + info.pid + ')');
        err.code = 'UPDATE_BUSY';
        throw err;
      }
      // Lock basi (proses sudah mati) → hapus dan coba lagi.
      try { fs.unlinkSync(lockPath); } catch (_) { /* abaikan */ }
    }
  }
  const err = new Error('gagal membuat lock update');
  err.code = 'UPDATE_BUSY';
  throw err;
}

function releaseUpdateLock(root) {
  try { fs.unlinkSync(path.join(root, UPDATE_LOCK_FILE)); } catch (e) { /* abaikan */ }
}

function assertWritableRoot(root) {
  try { fs.accessSync(root, fs.constants.W_OK); }
  catch (e) {
    const err = new Error('tidak punya izin menulis ke folder aplikasi: ' + root + ' — jalankan installer dengan izin yang cukup atau update manual');
    err.code = 'EACCES';
    throw err;
  }
}

/* ---------------- download & apply release ---------------- */

async function downloadTarball(url, opts = {}) {
  const fetchImpl = opts.fetchImpl || global.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('fetch tidak tersedia (butuh Node.js 18+)');
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 120000);
  const maxBytes = Math.max(1024, Number(opts.maxBytes) || MAX_TARBALL_BYTES);
  const { signal, clear } = makeTimeoutSignal(timeoutMs);
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'kykloo/' + (opts.appVersion || '0') },
      signal
    });
    if (!res.ok) throw new Error('unduh rilis gagal: HTTP ' + res.status);
    const len = Number(res.headers && res.headers.get ? res.headers.get('content-length') : 0);
    if (len && len > maxBytes) throw new Error('arsip rilis terlalu besar (' + len + ' bytes)');
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length > maxBytes) throw new Error('arsip rilis terlalu besar (' + buf.length + ' bytes)');
    return buf;
  } catch (e) {
    if (e && (e.name === 'AbortError' || e.code === 'ABORT_ERR')) {
      const err = new Error('unduh rilis timeout setelah ' + timeoutMs + 'ms');
      err.code = 'ETIMEDOUT';
      throw err;
    }
    throw e;
  } finally {
    clear();
  }
}

// applyRelease — unduh + pasang satu rilis ke root. Dipakai server dan launcher.
async function applyRelease(opts = {}) {
  const root = path.resolve(opts.root);
  const release = opts.release;
  if (!release || !release.tarballUrl) throw new Error('info rilis tidak lengkap');
  const target = normalizeVersion(release.version || release.tag);
  if (!parseVersion(target)) throw new Error('versi rilis tidak valid: ' + (release.version || release.tag));
  if (opts.currentVersion && normalizeVersion(opts.currentVersion) === target) {
    const err = new Error('aplikasi sudah versi v' + target);
    err.code = 'ALREADY_LATEST';
    throw err;
  }
  assertWritableRoot(root);
  acquireUpdateLock(root, opts.lockOwner || process.pid);
  let stageDir = null;
  const progress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  try {
    progress({ status: 'downloading', message: 'Mengunduh rilis v' + target + '…' });
    const buf = await downloadTarball(release.tarballUrl, {
      fetchImpl: opts.fetchImpl,
      timeoutMs: opts.downloadTimeoutMs || 120000,
      maxBytes: opts.maxBytes,
      appVersion: opts.currentVersion
    });
    progress({ status: 'extracting', message: 'Mengekstrak file rilis…' });
    stageDir = fs.mkdtempSync(path.join(opts.tmpRoot || os.tmpdir(), 'kykloo-stage-'));
    extractTarGz(buf, stageDir);
    const stagePkg = readJsonSafe(path.join(stageDir, 'package.json'));
    if (!stagePkg || normalizeVersion(stagePkg.version) !== target) {
      throw new Error('versi rilis tidak cocok: package.json ' + (stagePkg && stagePkg.version || '?') + ' vs target ' + target);
    }
    progress({ status: 'applying', message: 'Memasang file baru (data konfigurasi dilindungi)…' });
    const res = await applyStagedUpdate({
      root,
      stageDir,
      targetVersion: target,
      currentVersion: opts.currentVersion,
      protectedAbs: opts.protectedPaths || [],
      runInstall: opts.runInstall,
      npmBin: opts.npmBin,
      npmTimeoutMs: opts.npmTimeoutMs,
      log: opts.log
    });
    const result = {
      ok: true,
      fromVersion: normalizeVersion(opts.currentVersion || res.fromVersion || ''),
      toVersion: target,
      at: new Date().toISOString(),
      updatedFiles: res.updatedFiles,
      depsChanged: res.depsChanged,
      protectedFiles: res.protectedFiles
    };
    writeUpdateResult(root, result);
    return result;
  } catch (e) {
    const result = {
      ok: false,
      fromVersion: normalizeVersion(opts.currentVersion || ''),
      toVersion: target,
      at: new Date().toISOString(),
      error: String(e && e.message || e)
    };
    writeUpdateResult(root, result);
    throw e;
  } finally {
    if (stageDir) { try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch (e) { /* abaikan */ } }
    releaseUpdateLock(root);
  }
}

/* ---------------- service (server-side state + background check) ---------------- */

function createUpdateService(opts = {}) {
  const appVersion = normalizeVersion(opts.appVersion || '0.0.0');
  const root = path.resolve(opts.root || path.join(__dirname, '..'));
  const protectedPaths = opts.protectedPaths || [];
  const emitter = new EventEmitter();
  const enabled = opts.enabled !== false;
  const intervalMs = Math.max(1000, Number(opts.intervalMs) || 24 * 60 * 60 * 1000);
  const timeoutMs = Math.max(500, Number(opts.timeoutMs) || 8000);
  const startupDelayMs = Math.max(0, Number(opts.startupDelayMs === undefined ? 5000 : opts.startupDelayMs));
  const minManualCheckMs = Math.max(0, Number(opts.minManualCheckMs === undefined ? 30000 : opts.minManualCheckMs));

  let state = {
    enabled,
    currentVersion: appVersion,
    latestVersion: null,
    updateAvailable: false,
    release: null,
    checkedAt: null,
    checking: false,
    error: null
  };
  let applyState = { status: 'idle', version: null, message: '', error: null, startedAt: null, updatedAt: null };
  let lastApplyResult = readUpdateResult(root);
  let inflightCheck = null;
  let startupTimer = null;
  let intervalTimer = null;
  let lastAttemptAt = 0;

  function snapshot() {
    return Object.assign({}, state, { apply: Object.assign({}, applyState), lastApply: lastApplyResult });
  }
  function emitChange() { emitter.emit('update', snapshot()); }
  function setApply(patch) {
    applyState = Object.assign({}, applyState, patch, { updatedAt: new Date().toISOString() });
    emitChange();
  }
  function isApplying() {
    return ['downloading', 'extracting', 'applying', 'restarting'].includes(applyState.status);
  }

  async function doCheck() {
    if (!enabled) {
      state = Object.assign({}, state, { checking: false, error: null });
      emitChange();
      return snapshot();
    }
    if (inflightCheck) return inflightCheck;
    lastAttemptAt = Date.now();
    state = Object.assign({}, state, { checking: true, error: null });
    emitChange();
    inflightCheck = (async () => {
      try {
        const release = await fetchLatestRelease({
          apiUrl: opts.apiUrl,
          repo: opts.repo,
          appVersion,
          timeoutMs,
          fetchImpl: opts.fetchImpl
        });
        const newer = isNewerVersion(release.version, appVersion);
        state = Object.assign({}, state, {
          checking: false,
          latestVersion: release.version,
          updateAvailable: newer,
          release: newer ? release : null,
          checkedAt: new Date().toISOString(),
          error: null
        });
      } catch (e) {
        state = Object.assign({}, state, {
          checking: false,
          checkedAt: state.checkedAt,
          error: String(e && e.message || e)
        });
      } finally {
        inflightCheck = null;
        emitChange();
      }
      return snapshot();
    })();
    return inflightCheck;
  }

  async function checkNow() {
    return doCheck();
  }

  async function checkManual() {
    const now = Date.now();
    if (lastAttemptAt && (now - lastAttemptAt) < minManualCheckMs) {
      const err = new Error('cek update terlalu sering — coba lagi sebentar lagi');
      err.code = 'THROTTLED';
      throw err;
    }
    return doCheck();
  }

  async function applyUpdate(applyOpts = {}) {
    if (isApplying()) {
      const err = new Error('update sedang berjalan');
      err.code = 'UPDATE_BUSY';
      throw err;
    }
    if (!enabled) {
      const err = new Error('pengecekan update dinonaktifkan (UPDATE_CHECK_ENABLED=false)');
      err.code = 'UPDATE_DISABLED';
      throw err;
    }
    if (!state.updateAvailable || !state.release) {
      const err = new Error('tidak ada update yang tersedia');
      err.code = 'NO_UPDATE';
      throw err;
    }
    if (applyOpts.version && normalizeVersion(applyOpts.version) !== state.latestVersion) {
      const err = new Error('versi target tidak cocok dengan rilis terbaru v' + state.latestVersion);
      err.code = 'VERSION_MISMATCH';
      throw err;
    }
    const release = state.release;
    const target = state.latestVersion;
    applyState = {
      status: 'downloading',
      version: target,
      message: 'Mengunduh rilis v' + target + '…',
      error: null,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    emitChange();
    try {
      const result = await applyRelease({
        root,
        release,
        currentVersion: appVersion,
        protectedPaths,
        fetchImpl: opts.fetchImpl || applyOpts.fetchImpl,
        downloadTimeoutMs: applyOpts.downloadTimeoutMs || opts.downloadTimeoutMs,
        maxBytes: applyOpts.maxBytes || opts.maxBytes,
        runInstall: applyOpts.runInstall,
        npmBin: applyOpts.npmBin,
        npmTimeoutMs: applyOpts.npmTimeoutMs,
        tmpRoot: applyOpts.tmpRoot,
        log: opts.log,
        onProgress: (p) => setApply(p)
      });
      lastApplyResult = result;
      setApply({ status: 'restarting', message: 'Update terpasang — memulai ulang server…', error: null });
      if (typeof applyOpts.onRestart === 'function') {
        try { await applyOpts.onRestart(result); } catch (e) { /* restart gagal bukan error update file */ }
      }
      setApply({ status: 'done', message: 'Update ke v' + target + ' selesai.', error: null });
      return result;
    } catch (e) {
      lastApplyResult = { ok: false, fromVersion: appVersion, toVersion: target, at: new Date().toISOString(), error: String(e && e.message || e) };
      setApply({ status: 'error', version: target, message: 'Update gagal.', error: String(e && e.message || e) });
      throw e;
    }
  }

  function start() {
    if (!enabled) return;
    if (startupDelayMs >= 0) {
      startupTimer = setTimeout(() => { doCheck().catch(() => {}); }, startupDelayMs);
      if (startupTimer && typeof startupTimer.unref === 'function') startupTimer.unref();
    }
    if (intervalMs > 0) {
      intervalTimer = setInterval(() => { doCheck().catch(() => {}); }, intervalMs);
      if (intervalTimer && typeof intervalTimer.unref === 'function') intervalTimer.unref();
    }
  }

  function stop() {
    if (startupTimer) clearTimeout(startupTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    startupTimer = null;
    intervalTimer = null;
  }

  function subscribe(fn) {
    emitter.on('update', fn);
    return () => emitter.removeListener('update', fn);
  }

  return {
    start,
    stop,
    checkNow,
    checkManual,
    applyUpdate,
    getState: snapshot,
    isApplying,
    subscribe,
    root,
    enabled
  };
}

module.exports = {
  DEFAULT_REPO,
  DEFAULT_API_URL,
  UPDATE_RESULT_FILE,
  UPDATE_LOCK_FILE,
  parseVersion,
  versionString,
  normalizeVersion,
  compareVersions,
  isNewerVersion,
  fetchLatestRelease,
  extractTarGz,
  isProtectedRel,
  isVolatileRel,
  collectProtectedFiles,
  applyStagedUpdate,
  readUpdateResult,
  writeUpdateResult,
  acquireUpdateLock,
  releaseUpdateLock,
  assertWritableRoot,
  downloadTarball,
  applyRelease,
  createUpdateService
};
