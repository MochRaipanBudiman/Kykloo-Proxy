#!/usr/bin/env node
// bin/kykloo.js — launcher Kyklóo Proxy: menu interaktif + flags (zero-dep di luar systray2).
// `kykloo` tanpa argumen → menu: Dashboard (Enter) / Terminal / Settings / Autostart / Reset password.
// Flag: --dashboard --server --settings --autostart on|off|status --reset-password
//       --port <n> --no-browser --no-tray --help --version
const fs = require('fs');
const path = require('path');
const http = require('http');
const readline = require('readline');
const { spawn } = require('child_process');
const updateLib = require('../lib/update');
const { loadEnvFile } = require('../lib/config');

const ROOT = path.join(__dirname, '..');
const SERVER_JS = path.join(ROOT, 'server.js');
const PKG = require(path.join(ROOT, 'package.json'));
const DEFAULT_PORT = 27110;

function settingsPath() {
  return process.env.SETTINGS_PATH ? path.resolve(process.env.SETTINGS_PATH) : path.join(ROOT, 'settings.json');
}
function envFilePath() {
  return process.env.KYKLOO_ENV_PATH ? path.resolve(process.env.KYKLOO_ENV_PATH) : path.join(ROOT, '.env');
}

/* ---------- parsing & util murni (diuji test-launcher) ---------- */

// parseArgs(argv) → { mode, port, browser, tray, autostart, yes }
// mode: 'menu' | 'dashboard' | 'server' | 'settings' | 'autostart' | 'reset-password' | 'update' | 'help' | 'version'
function parseArgs(argv) {
  const out = { mode: 'menu', port: null, browser: true, tray: true, autostart: null, yes: false };
  const args = Array.isArray(argv) ? argv.slice() : [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '--dashboard' || a === 'dashboard') out.mode = 'dashboard';
    else if (a === '--server' || a === '--terminal' || a === 'server' || a === 'terminal') out.mode = 'server';
    else if (a === '--settings' || a === 'settings') out.mode = 'settings';
    else if (a === '--reset-password' || a === 'reset-password') out.mode = 'reset-password';
    else if (a === '--update' || a === 'update') out.mode = 'update';
    else if (a === '--yes' || a === '-y') out.yes = true;
    else if (a === '--help' || a === '-h' || a === 'help') out.mode = 'help';
    else if (a === '--version' || a === '-v' || a === 'version') out.mode = 'version';
    else if (a === '--no-browser') out.browser = false;
    else if (a === '--no-tray') out.tray = false;
    else if (a === '--autostart' || a === 'autostart') {
      const v = String(args[i + 1] || '').toLowerCase();
      if (v === 'on' || v === 'off' || v === 'status') { out.mode = 'autostart'; out.autostart = v; i++; }
      else { out.mode = 'autostart'; out.autostart = null; } // interaktif: tanya on/off
    } else if (a === '--port' || a === 'port') {
      const n = parseInt(args[i + 1], 10);
      if (Number.isInteger(n) && n >= 1 && n <= 65535) { out.port = n; i++; }
      out.portError = !Number.isInteger(n) || n < 1 || n > 65535;
    } else if (a.startsWith('--')) {
      out.unknown = out.unknown || [];
      out.unknown.push(a);
    }
  }
  return out;
}

// updateEnvFile(filePath, key, value) — set/update satu key di .env, sisanya utuh.
// Key sudah ada → ganti barisnya; belum ada → append. Komentar & key lain tidak disentuh.
function updateEnvFile(filePath, key, value) {
  const k = String(key).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error('nama env tidak valid: ' + key);
  let text = '';
  try { text = fs.readFileSync(filePath, 'utf8'); } catch (e) { text = ''; }
  const lines = text.length ? text.replace(/\r\n/g, '\n').split('\n') : [];
  const re = new RegExp('^\\s*' + k + '\\s*=');
  let found = false;
  const next = lines.map((line) => {
    if (re.test(line)) { found = true; return k + '=' + value; }
    return line;
  });
  if (!found) next.push(k + '=' + value);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, next.join('\n') + '\n');
  return { key: k, value: String(value), replaced: found };
}

// resetPassword(settingsFile) — hapus blok auth dari settings.json (token/pricing tetap).
// Dashboard berikutnya menampilkan gate "buat password" lagi.
function resetPassword(settingsFile) {
  let data = {};
  try {
    const text = fs.readFileSync(settingsFile, 'utf8');
    if (text.trim()) data = JSON.parse(text);
  } catch (e) { /* file hilang/rusak → mulai bersih */ }
  const had = !!(data && data.auth);
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    delete data.auth;
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(data, null, 2) + '\n');
  }
  return { reset: had };
}

/* ---------- update aplikasi (GitHub Releases) ---------- */

function pidFilePath() {
  return process.env.KYKLOO_PID_FILE ? path.resolve(process.env.KYKLOO_PID_FILE) : path.join(ROOT, 'kykloo.pid');
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; }
  catch (e) { return e && e.code === 'EPERM'; }
}

// readPidInfo() → { pid, port, host, version } bila server Kyklóo sedang berjalan (PID file valid).
function readPidInfo() {
  try {
    const raw = fs.readFileSync(pidFilePath(), 'utf8').trim();
    if (!raw) return null;
    let info;
    try { info = JSON.parse(raw); } catch (e) { info = { pid: Number(raw) }; }
    const pid = Number(info && info.pid);
    if (!Number.isInteger(pid) || pid <= 0 || !isPidAlive(pid)) return null;
    return {
      pid,
      port: Number(info.port) || Number(process.env.PORT) || DEFAULT_PORT,
      host: info.host || process.env.HOST || '127.0.0.1',
      version: info.version || null
    };
  } catch (e) { return null; }
}

function updateRuntimeConfig() {
  try { loadEnvFile(envFilePath()); } catch (e) { /* abaikan */ }
  const rawEnabled = process.env.UPDATE_CHECK_ENABLED;
  const enabled = rawEnabled === undefined || String(rawEnabled).trim() === ''
    ? true
    : ['1', 'true', 'yes', 'on'].includes(String(rawEnabled).trim().toLowerCase());
  return {
    enabled,
    apiUrl: String(process.env.UPDATE_API_URL || 'https://api.github.com').trim().replace(/\/+$/, ''),
    repo: String(process.env.UPDATE_REPO || 'MochRaipanBudiman/Kykloo-Proxy').trim(),
    timeoutMs: Math.max(500, Number(process.env.UPDATE_CHECK_TIMEOUT_MS) || 8000)
  };
}

// checkForUpdateCli — cek rilis terbaru; gagal jaringan tidak melempar error.
async function checkForUpdateCli(opts = {}) {
  const cfg = updateRuntimeConfig();
  const currentVersion = updateLib.normalizeVersion(opts.currentVersion || PKG.version);
  if (!cfg.enabled) {
    return { enabled: false, currentVersion, latestVersion: null, updateAvailable: false, release: null, error: null };
  }
  try {
    const release = await updateLib.fetchLatestRelease({
      apiUrl: cfg.apiUrl,
      repo: cfg.repo,
      appVersion: currentVersion,
      timeoutMs: Math.max(500, Number(opts.timeoutMs) || cfg.timeoutMs),
      fetchImpl: opts.fetchImpl
    });
    return {
      enabled: true,
      currentVersion,
      latestVersion: release.version,
      updateAvailable: updateLib.isNewerVersion(release.version, currentVersion),
      release,
      error: null
    };
  } catch (e) {
    return {
      enabled: true,
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      release: null,
      error: String(e && e.message || e)
    };
  }
}

function protectedPathsFor(root) {
  const base = root || ROOT;
  return [
    process.env.POOLS_PATH ? path.resolve(process.env.POOLS_PATH) : path.join(base, 'pools.json'),
    process.env.SETTINGS_PATH ? path.resolve(process.env.SETTINGS_PATH) : path.join(base, 'settings.json'),
    process.env.USAGE_PATH ? path.resolve(process.env.USAGE_PATH) : path.join(base, 'usage.jsonl')
  ];
}

function waitPidExit(pid, timeoutMs = 8000) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (!isPidAlive(pid)) return resolve(true);
      if (Date.now() - t0 >= timeoutMs) return resolve(false);
      setTimeout(tick, 120);
    };
    tick();
  });
}

async function stopRunningServer(info) {
  if (!info || !info.pid) return { stopped: false, forced: false };
  if (!isPidAlive(info.pid)) return { stopped: true, forced: false };
  try { process.kill(info.pid, 'SIGTERM'); } catch (e) { /* proses sudah hilang */ }
  let dead = await waitPidExit(info.pid, 8000);
  let forced = false;
  if (!dead) {
    try { process.kill(info.pid, 'SIGKILL'); forced = true; } catch (e) { /* abaikan */ }
    dead = await waitPidExit(info.pid, 1500);
  }
  return { stopped: dead, forced };
}

// applyCliUpdate — pasang rilis dari terminal (stop server bila berjalan, update, restart).
async function applyCliUpdate(opts = {}) {
  const root = path.resolve(opts.root || ROOT);
  const release = opts.release;
  if (!release) throw new Error('info rilis tidak tersedia');
  const currentVersion = updateLib.normalizeVersion(opts.currentVersion || PKG.version);
  const log = typeof opts.onProgress === 'function'
    ? opts.onProgress
    : (p) => { if (p && p.message) console.log('  ' + p.message); };

  let pidInfo = null;
  let stoppedServer = false;
  if (opts.stopServer !== false) {
    pidInfo = readPidInfo();
    if (pidInfo) {
      log({ status: 'stopping', message: 'Menghentikan server yang berjalan (pid ' + pidInfo.pid + ')…' });
      const st = await stopRunningServer(pidInfo);
      if (!st.stopped) throw new Error('server masih berjalan (pid ' + pidInfo.pid + ') — hentikan dulu lalu coba lagi');
      stoppedServer = true;
    }
  }

  const restartServer = async () => {
    if (!stoppedServer || opts.restartServer === false) return false;
    const logFile = path.join(root, 'kykloo.log');
    log({ status: 'restarting', message: 'Menjalankan ulang server…' });
    const child = startServerBackground(pidInfo.port, logFile, Object.assign({}, opts, { root }));
    const ready = await waitForServer(pidInfo.port, pidInfo.host, 15000);
    if (!ready) console.log('Server belum siap setelah 15s — cek ' + logFile + ' (pid ' + child.pid + ').');
    return ready;
  };

  try {
    const result = await updateLib.applyRelease({
      root,
      release,
      currentVersion,
      protectedPaths: protectedPathsFor(root),
      runInstall: opts.runInstall,
      npmBin: opts.npmBin,
      npmTimeoutMs: opts.npmTimeoutMs,
      fetchImpl: opts.fetchImpl,
      downloadTimeoutMs: opts.downloadTimeoutMs,
      tmpRoot: opts.tmpRoot,
      onProgress: log
    });
    let restarted = false;
    if (stoppedServer) {
      try { restarted = await restartServer(); }
      catch (e) { console.log('Gagal menjalankan ulang server: ' + (e && e.message || e)); }
    }
    return Object.assign({}, result, { restarted, stoppedServer });
  } catch (e) {
    if (stoppedServer) {
      console.log('Update gagal — menjalankan kembali server versi lama…');
      try { await restartServer(); } catch (_) { /* upaya terbaik */ }
    }
    throw e;
  }
}

function formatReleaseNotice(chk) {
  const lines = [];
  lines.push('Pembaruan Kyklóo tersedia: v' + chk.currentVersion + ' → v' + chk.latestVersion);
  const rel = chk.release;
  if (rel && rel.name && rel.name !== rel.tag) lines.push('  Rilis: ' + rel.name + (rel.publishedAt ? ' (' + String(rel.publishedAt).slice(0, 10) + ')' : ''));
  if (rel && rel.url) lines.push('  Detail: ' + rel.url);
  return lines.join('\n');
}

async function actionUpdate(opts = {}) {
  const pre = opts.prechecked || await checkForUpdateCli({
    timeoutMs: opts.checkTimeoutMs || 8000,
    fetchImpl: opts.fetchImpl,
    currentVersion: opts.currentVersion
  });
  if (!pre.enabled) {
    console.log('Pengecekan update dinonaktifkan (UPDATE_CHECK_ENABLED=false).');
    return { ok: false, disabled: true };
  }
  if (pre.error) {
    console.error('Gagal cek update: ' + pre.error);
    return { ok: false, error: pre.error };
  }
  if (!pre.updateAvailable) {
    console.log('Kyklóo sudah versi terbaru (v' + pre.latestVersion + ').');
    return { ok: true, upToDate: true, version: pre.latestVersion };
  }
  console.log(formatReleaseNotice(pre));
  console.log('Data konfigurasi Anda (pools, settings, usage, .env) tidak akan ditimpa.');

  let choice = opts.yes === true ? 'update' : null;
  if (!choice) {
    if (!process.stdin.isTTY || opts.interactive === false) {
      console.log('Jalankan "kykloo update --yes" untuk memperbarui ke v' + pre.latestVersion + '.');
      return { ok: false, updateAvailable: true, nonInteractive: true, latestVersion: pre.latestVersion };
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ans = await new Promise((res) => rl.question('Pilih [1=Update, 2=Nanti] (Enter=Nanti): ', (a) => res(String(a || '').trim())));
    rl.close();
    choice = (ans === '1' || /^u(?:pdate)?$/i.test(ans) || /^y(?:es)?$/i.test(ans)) ? 'update' : 'nanti';
  }
  if (choice !== 'update') {
    console.log('Update ditunda. Jalankan "kykloo update" kapan saja.');
    return { ok: true, deferred: true, updateAvailable: true, latestVersion: pre.latestVersion };
  }

  console.log('\nMemperbarui Kyklóo ke v' + pre.latestVersion + '…');
  try {
    const result = await applyCliUpdate({
      root: opts.root,
      release: pre.release,
      currentVersion: pre.currentVersion,
      stopServer: opts.stopServer,
      restartServer: opts.restartServer,
      runInstall: opts.runInstall,
      npmBin: opts.npmBin,
      npmTimeoutMs: opts.npmTimeoutMs,
      fetchImpl: opts.fetchImpl,
      downloadTimeoutMs: opts.downloadTimeoutMs,
      tmpRoot: opts.tmpRoot,
      tray: opts.tray,
      onProgress: opts.onProgress || ((p) => { if (p && p.message) console.log('  ' + p.message); })
    });
    console.log('\nBerhasil diperbarui ke v' + result.toVersion + ' (' + result.updatedFiles + ' file).');
    if (result.protectedFiles) console.log('Data user dilindungi & diverifikasi: ' + result.protectedFiles + ' file tidak berubah.');
    if (!result.restarted) {
      const stillRunning = readPidInfo();
      if (stillRunning) console.log('Server yang berjalan perlu di-restart agar versi baru aktif.');
      else console.log('Server belum berjalan — jalankan "kykloo" atau "kykloo --dashboard".');
    }
    return { ok: true, updated: true, result };
  } catch (e) {
    console.error('\nUpdate gagal: ' + (e && e.message || e));
    console.error('Data konfigurasi Anda tidak berubah — periksa pesan di atas lalu coba lagi.');
    return { ok: false, error: String(e && e.message || e) };
  }
}

// One-line notice untuk mode --dashboard / --server (tanpa prompt).
async function announceUpdateOneLine(opts = {}) {
  if (opts.checkUpdate === false) return null;
  const chk = await checkForUpdateCli({ timeoutMs: 1500, fetchImpl: opts.fetchImpl, currentVersion: opts.currentVersion });
  if (chk.enabled && chk.updateAvailable) {
    console.log('Pembaruan tersedia: v' + chk.currentVersion + ' → v' + chk.latestVersion + ' — jalankan "kykloo update" untuk memperbarui.');
  }
  return chk;
}

/* ---------- server: cek / jalankan ---------- */

function healthCheck(port, host, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.request({
      host: host || '127.0.0.1', port, path: '/health', method: 'GET', timeout: timeoutMs
    }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
      res.on('end', () => resolve({ ok: res.statusCode === 200, status: res.statusCode }));
    });
    req.on('error', () => resolve({ ok: false, status: 0 }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0 }); });
    req.end();
  });
}

async function waitForServer(port, host, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const h = await healthCheck(port, host);
    if (h.ok) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

// waitForReadyPort — tunggu server siap dan kembalikan port AKTIF.
// Bila server fallback ke port lain (port utama sibuk), port terdeteksi dari PID file.
async function waitForReadyPort(preferredPort, host, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const h = await healthCheck(preferredPort, host);
    if (h.ok) return preferredPort;
    const pidInfo = readPidInfo();
    if (pidInfo && pidInfo.port && pidInfo.port !== preferredPort) {
      const h2 = await healthCheck(pidInfo.port, host);
      if (h2.ok) return pidInfo.port;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return 0;
}

function serverEnv(port, opts = {}) {
  const env = Object.assign({}, process.env);
  if (port) env.PORT = String(port);
  if (opts && opts.tray === false) env.KYKLOO_NO_TRAY = '1';
  return env;
}

// startServerBackground — server detached, log ke file; launcher boleh exit.
// Server pemilik tray desktop (bukan launcher) agar ikon tetap ada setelah launcher keluar.
function startServerBackground(port, logFile, opts = {}) {
  const root = (opts && opts.root) ? path.resolve(opts.root) : ROOT;
  const serverJs = path.join(root, 'server.js');
  const child = spawn(process.execPath, [serverJs], {
    cwd: root,
    env: serverEnv(port, opts),
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fs.openSync(logFile, 'a'), fs.openSync(logFile, 'a')]
  });
  child.unref();
  return child;
}

// startServerForeground — server di foreground (log ke terminal, Ctrl+C stop).
function startServerForeground(port, opts = {}) {
  const root = (opts && opts.root) ? path.resolve(opts.root) : ROOT;
  const serverJs = path.join(root, 'server.js');
  const child = spawn(process.execPath, [serverJs], {
    cwd: root,
    env: serverEnv(port, opts),
    stdio: 'inherit'
  });
  return child;
}

function openBrowser(url) {
  const plat = process.platform;
  let cmd, args;
  if (plat === 'win32') { cmd = 'cmd'; args = ['/c', 'start', '', url]; }
  else if (plat === 'darwin') { cmd = 'open'; args = [url]; }
  else { cmd = 'xdg-open'; args = [url]; }
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => { /* tanpa GUI/headless: URL tetap dicetak */ });
    child.unref();
    return true;
  } catch (e) {
    return false;
  }
}

/* ---------- aksi ---------- */

async function actionDashboard(opts = {}) {
  const preferredPort = opts.port || Number(process.env.PORT) || DEFAULT_PORT;
  const host = process.env.HOST || '127.0.0.1';
  const shownHost = (host === '0.0.0.0' || host === '::') ? '127.0.0.1' : host;
  const running = await healthCheck(preferredPort, host);
  let child = null;
  let activePort = preferredPort;
  if (!running.ok) {
    const logFile = path.join(ROOT, 'kykloo.log');
    console.log('Menjalankan server Kyklóo (background, log: kykloo.log)…');
    child = startServerBackground(preferredPort, logFile, opts);
    activePort = await waitForReadyPort(preferredPort, host);
    if (!activePort) {
      console.error('Server gagal start dalam 15s — cek ' + logFile);
      return { ok: false, url: 'http://' + shownHost + ':' + preferredPort };
    }
    if (activePort !== preferredPort) {
      console.log('Port ' + preferredPort + ' sibuk — server memakai port cadangan ' + activePort + '.');
    }
  } else {
    console.log('Server Kyklóo sudah jalan.');
  }
  const url = 'http://' + shownHost + ':' + activePort;
  if (opts.browser !== false) {
    openBrowser(url);
    console.log('Membuka dashboard: ' + url);
  } else {
    console.log('Dashboard: ' + url + '  (buka manual di browser)');
  }
  if (opts.tray !== false) {
    console.log('Tray desktop dikelola server Kyklóo (ikon Kykloo muncul di taskbar selama server berjalan).');
  }
  if (child) {
    console.log('Server berjalan di background (pid ' + child.pid + '). Launcher boleh ditutup.');
  }
  return { ok: true, url, tray: opts.tray !== false };
}

function actionServer(opts = {}) {
  const port = opts.port || null;
  console.log('Menjalankan server di foreground (Ctrl+C untuk berhenti)…');
  const child = startServerForeground(port, opts);
  child.on('exit', (code) => { process.exit(code === null ? 0 : code); });
  return { ok: true, mode: 'foreground' };
}

// actionSettings — editor interaktif .env (port, key-health, autostart).
// Bukan TTY → tampilkan settings saat ini saja (testable / pipe-friendly).
async function actionSettings(opts = {}) {
  const { createAutostart } = require('../lib/autostart');
  const auto = createAutostart();
  const st = auto.status();
  const env = {
    PORT: process.env.PORT || String(DEFAULT_PORT),
    KEY_HEALTH_ENABLED: process.env.KEY_HEALTH_ENABLED || 'true',
    KEY_HEALTH_INTERVAL_MS: process.env.KEY_HEALTH_INTERVAL_MS || '900000'
  };
  if (opts.interactive === false || !process.stdin.isTTY) {
    console.log('Settings Kyklóo (.env — restart server setelah diubah):');
    console.log('  PORT=' + env.PORT);
    console.log('  KEY_HEALTH_ENABLED=' + env.KEY_HEALTH_ENABLED);
    console.log('  KEY_HEALTH_INTERVAL_MS=' + env.KEY_HEALTH_INTERVAL_MS);
    console.log('  Autostart: ' + (st.enabled ? 'ON' : 'OFF') + ' (' + st.file + ')');
    return { ok: true, interactive: false };
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((res) => rl.question(q, (a) => res(String(a || '').trim())));
  console.log('Settings Kyklóo — tersimpan di .env (restart server agar berlaku).');
  for (;;) {
    console.log('\n  1) Port server [' + env.PORT + ']');
    console.log('  2) Key-health auto-test [on/off]');
    console.log('  3) Interval key-health (menit) [' + Math.round(Number(env.KEY_HEALTH_INTERVAL_MS) / 60000) + ']');
    console.log('  4) Autostart saat device start [' + (st.enabled ? 'on/off' : 'on') + ']');
    console.log('  0) Kembali');
    const pick = await ask('Pilih [0-4]: ');
    if (pick === '0' || pick === '') break;
    if (pick === '1') {
      const v = await ask('Port baru (1-65535) [' + env.PORT + ']: ');
      const n = parseInt(v, 10);
      if (Number.isInteger(n) && n >= 1 && n <= 65535) {
        updateEnvFile(envFilePath(), 'PORT', n);
        env.PORT = String(n);
        console.log('PORT=' + n + ' tersimpan.');
      } else console.log('Port tidak valid.');
    } else if (pick === '2') {
      const v = await ask('Key-health (on/off) [on]: ');
      const on = !/^(off|false|0|no)$/i.test(v || 'on');
      updateEnvFile(envFilePath(), 'KEY_HEALTH_ENABLED', on ? 'true' : 'false');
      env.KEY_HEALTH_ENABLED = on ? 'true' : 'false';
      console.log('KEY_HEALTH_ENABLED=' + (on ? 'true' : 'false') + ' tersimpan.');
    } else if (pick === '3') {
      const v = await ask('Interval menit (>=1) [' + Math.round(Number(env.KEY_HEALTH_INTERVAL_MS) / 60000) + ']: ');
      const n = parseInt(v, 10);
      if (Number.isInteger(n) && n >= 1) {
        updateEnvFile(envFilePath(), 'KEY_HEALTH_INTERVAL_MS', n * 60000);
        env.KEY_HEALTH_INTERVAL_MS = String(n * 60000);
        console.log('Interval ' + n + ' menit tersimpan.');
      } else console.log('Interval tidak valid.');
    } else if (pick === '4') {
      const v = await ask('Autostart (on/off) [' + (st.enabled ? 'on' : 'off') + ']: ');
      const want = (v || (st.enabled ? 'off' : 'on')).toLowerCase();
      const r = want === 'off' ? auto.disable() : auto.enable();
      console.log('Autostart ' + (r.enabled ? 'AKTIF' : 'OFF') + ' (' + r.platform + ': ' + r.file + ')');
    } else {
      console.log('Pilihan tidak dikenal.');
    }
  }
  rl.close();
  return { ok: true, interactive: true };
}

function actionAutostart(state, opts = {}) {
  const { createAutostart } = require('../lib/autostart');
  const auto = createAutostart();
  if (state === 'on') { const r = auto.enable(); console.log('Autostart AKTIF (' + r.platform + ': ' + r.file + ')'); return r; }
  if (state === 'off') { const r = auto.disable(); console.log('Autostart OFF (' + r.file + ')'); return r; }
  const st = auto.status();
  console.log('Autostart: ' + (st.enabled ? 'ON' : 'OFF') + ' (' + st.platform + ': ' + st.file + ')');
  return st;
}

function actionResetPassword() {
  const f = settingsPath();
  const r = resetPassword(f);
  console.log(r.reset
    ? 'Password dashboard dihapus dari settings.json — buka dashboard untuk membuat password baru.'
    : 'Belum ada password yang diset — tidak ada yang direset.');
  return r;
}

function printHelp() {
  console.log('Kyklóo Proxy v' + PKG.version + ' — launcher\n' +
    '\n' +
    'Pemakaian: kykloo [mode] [opsi]\n' +
    '\n' +
    'Mode (tanpa argumen → menu interaktif):\n' +
    '  (Enter)          Dashboard — jalankan server + buka browser (+ tray desktop)\n' +
    '  --dashboard      Sama seperti pilihan menu 1\n' +
    '  --server         Terminal — server di foreground, log di terminal\n' +
    '  --settings       Settings — ubah port / key-health / autostart (tersimpan di .env)\n' +
    '  --autostart      on | off | status — jalankan otomatis saat device start\n' +
    '  --reset-password Hapus password dashboard (gate setup muncul lagi)\n' +
    '  update           Cek & pasang update terbaru dari GitHub (data user aman)\n' +
    '\n' +
    'Opsi:\n' +
    '  --port <n>       Port server untuk run ini (default .env/' + DEFAULT_PORT + ')\n' +
    '  --no-browser     Jangan buka browser otomatis\n' +
    '  --no-tray        Jangan pasang tray desktop\n' +
    '  --yes, -y        Untuk `kykloo update`: langsung pasang tanpa konfirmasi\n' +
    '  --help           Bantuan ini\n' +
    '  --version        Versi Kyklóo\n');
}

/* ---------- menu interaktif ---------- */

async function interactiveMenu(opts = {}) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((res) => rl.question(q, (a) => res(String(a || '').trim())));
  console.log('Kyklóo Proxy v' + PKG.version + '\n');
  let updateChecked = opts.checkUpdate === false;
  for (;;) {
    if (!updateChecked) {
      updateChecked = true;
      const chk = await checkForUpdateCli({
        timeoutMs: opts.checkTimeoutMs || 2500,
        fetchImpl: opts.fetchImpl,
        currentVersion: opts.currentVersion
      });
      if (chk.enabled && chk.updateAvailable) {
        console.log(formatReleaseNotice(chk));
        console.log('  1) Update sekarang');
        console.log('  2) Nanti');
        const u = await ask('Pilih [1-2, Enter=2]: ');
        if (u === '1' || /^u(?:pdate)?$/i.test(u) || /^y(?:es)?$/i.test(u)) {
          rl.close();
          await actionUpdate(Object.assign({}, opts, { yes: true, prechecked: chk }));
          return null;
        }
        console.log('Update ditunda — jalankan "kykloo update" kapan saja.\n');
      }
    }
    console.log('  1) Dashboard  — buka browser + server (Enter)');
    console.log('  2) Terminal   — server di foreground (log terminal)');
    console.log('  3) Settings   — port / key-health / autostart');
    console.log('  4) Reset password dashboard');
    console.log('  0) Keluar');
    const pick = await ask('Pilih [1-4, Enter=1]: ');
    if (pick === '' || pick === '1') { rl.close(); return 'dashboard'; }
    if (pick === '2') { rl.close(); return 'server'; }
    if (pick === '3') { await actionSettings({}); continue; }
    if (pick === '4') { actionResetPassword(); continue; }
    if (pick === '0') { rl.close(); return null; }
    console.log('Pilihan tidak dikenal — coba lagi.');
  }
}

/* ---------- main ---------- */

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.unknown && opts.unknown.length) {
    console.error('Flag tidak dikenal: ' + opts.unknown.join(', ') + ' — lihat kykloo --help');
  }
  if (opts.portError) console.error('Port tidak valid — pakai --port 1-65535.');
  switch (opts.mode) {
    case 'help': printHelp(); return 0;
    case 'version': console.log(PKG.version); return 0;
    case 'update': await actionUpdate(opts); return 0;
    case 'dashboard': await actionDashboard(opts); await announceUpdateOneLine(opts); return 0;
    case 'server': await announceUpdateOneLine(opts); actionServer(opts); return 0;
    case 'settings': await actionSettings(opts); return 0;
    case 'autostart': actionAutostart(opts.autostart, opts); return 0;
    case 'reset-password': actionResetPassword(); return 0;
    default: {
      if (!process.stdin.isTTY) {
        // Non-interaktif (pipe/CI): default = dashboard sekali jalan.
        await actionDashboard(opts);
        await announceUpdateOneLine(opts);
        return 0;
      }
      const mode = await interactiveMenu(opts);
      if (!mode) return 0;
      if (mode === 'dashboard') await actionDashboard(opts);
      if (mode === 'server') actionServer(opts);
      return 0;
    }
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error('kykloo gagal: ' + (e && e.message || e));
    process.exit(1);
  });
}

module.exports = {
  parseArgs, updateEnvFile, resetPassword, healthCheck, waitForServer, waitForReadyPort,
  openBrowser, startServerBackground, startServerForeground,
  pidFilePath, readPidInfo, checkForUpdateCli, applyCliUpdate, actionUpdate,
  announceUpdateOneLine, formatReleaseNotice, protectedPathsFor,
  actionDashboard, actionServer, actionSettings, actionAutostart, actionResetPassword,
  interactiveMenu, main, SERVER_JS, ROOT
};
