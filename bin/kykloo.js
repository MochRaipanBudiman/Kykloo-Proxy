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

const ROOT = path.join(__dirname, '..');
const SERVER_JS = path.join(ROOT, 'server.js');
const PKG = require(path.join(ROOT, 'package.json'));

function settingsPath() {
  return process.env.SETTINGS_PATH ? path.resolve(process.env.SETTINGS_PATH) : path.join(ROOT, 'settings.json');
}
function envFilePath() {
  return process.env.KYKLOO_ENV_PATH ? path.resolve(process.env.KYKLOO_ENV_PATH) : path.join(ROOT, '.env');
}

/* ---------- parsing & util murni (diuji test-launcher) ---------- */

// parseArgs(argv) → { mode, port, browser, tray, autostart }
// mode: 'menu' | 'dashboard' | 'server' | 'settings' | 'autostart' | 'reset-password' | 'help' | 'version'
function parseArgs(argv) {
  const out = { mode: 'menu', port: null, browser: true, tray: true, autostart: null };
  const args = Array.isArray(argv) ? argv.slice() : [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '--dashboard' || a === 'dashboard') out.mode = 'dashboard';
    else if (a === '--server' || a === '--terminal' || a === 'server' || a === 'terminal') out.mode = 'server';
    else if (a === '--settings' || a === 'settings') out.mode = 'settings';
    else if (a === '--reset-password' || a === 'reset-password') out.mode = 'reset-password';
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

function serverEnv(port) {
  const env = Object.assign({}, process.env);
  if (port) env.PORT = String(port);
  return env;
}

// startServerBackground — server detached, log ke file; launcher boleh exit.
function startServerBackground(port, logFile) {
  const child = spawn(process.execPath, [SERVER_JS], {
    cwd: ROOT,
    env: serverEnv(port),
    detached: true,
    stdio: ['ignore', fs.openSync(logFile, 'a'), fs.openSync(logFile, 'a')]
  });
  child.unref();
  return child;
}

// startServerForeground — server di foreground (log ke terminal, Ctrl+C stop).
function startServerForeground(port) {
  const child = spawn(process.execPath, [SERVER_JS], {
    cwd: ROOT,
    env: serverEnv(port),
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
  const port = opts.port || null;
  const host = process.env.HOST || '127.0.0.1';
  const url = 'http://' + (host === '0.0.0.0' ? '127.0.0.1' : host) + ':' + (port || Number(process.env.PORT) || 3000);
  const running = await healthCheck(port || Number(process.env.PORT) || 3000, host);
  let child = null;
  if (!running.ok) {
    const logFile = path.join(ROOT, 'kykloo.log');
    console.log('Menjalankan server Kyklóo (background, log: kykloo.log)…');
    child = startServerBackground(port, logFile);
    const ready = await waitForServer(port || Number(process.env.PORT) || 3000, host);
    if (!ready) {
      console.error('Server gagal start dalam 15s — cek ' + logFile);
      return { ok: false, url };
    }
  } else {
    console.log('Server Kyklóo sudah jalan.');
  }
  if (opts.browser !== false) {
    openBrowser(url);
    console.log('Membuka dashboard: ' + url);
  } else {
    console.log('Dashboard: ' + url + '  (buka manual di browser)');
  }
  // Tray desktop (opsional, degradasi anggun bila headless).
  if (opts.tray !== false) {
    const { createTray } = require('../lib/tray');
    const { createAutostart } = require('../lib/autostart');
    const auto = createAutostart();
    const st = auto.status();
    const trayRes = createTray({
      autostartEnabled: st.enabled,
      onOpen: () => { openBrowser(url); },
      onRestart: () => {
        try { if (child) child.kill(); } catch (e) { /* sudah mati */ }
        const c = startServerBackground(port, path.join(ROOT, 'kykloo.log'));
        waitForServer(port || Number(process.env.PORT) || 3000, host).then((ok) => {
          console.log(ok ? 'Server di-restart.' : 'Restart server gagal — cek kykloo.log');
        });
      },
      onToggleAutostart: () => {
        const r = auto.toggle();
        if (trayRes.ok && trayRes.updateAutostartLabel) trayRes.updateAutostartLabel(r.enabled);
        console.log('Autostart ' + (r.enabled ? 'AKTIF' : 'OFF') + ' (' + r.platform + ': ' + r.file + ')');
      },
      onQuit: () => {
        try { if (child) child.kill(); } catch (e) { /* sudah mati */ }
        console.log('Tray ditutup' + (child ? ' — server background dihentikan.' : ' (server tetap jalan).'));
        process.exit(0);
      }
    });
    if (trayRes.ok) {
      console.log('Tray desktop aktif (klik tray: buka dashboard / restart / autostart / keluar).');
      // Process tetap hidup selama tray jalan (event loop systray2).
      return { ok: true, url, tray: true };
    }
    console.log('Tray desktop tidak tersedia (' + trayRes.reason + ') — mode tanpa tray.');
  }
  if (child) {
    console.log('Server berjalan di background (pid ' + child.pid + '). Keluar dari menu tidak mematikan server.');
  }
  return { ok: true, url, tray: false };
}

function actionServer(opts = {}) {
  const port = opts.port || null;
  console.log('Menjalankan server di foreground (Ctrl+C untuk berhenti)…');
  const child = startServerForeground(port);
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
    PORT: process.env.PORT || '3000',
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
    '\n' +
    'Opsi:\n' +
    '  --port <n>       Port server untuk run ini (default .env/3000)\n' +
    '  --no-browser     Jangan buka browser otomatis\n' +
    '  --no-tray        Jangan pasang tray desktop\n' +
    '  --help           Bantuan ini\n' +
    '  --version        Versi Kyklóo\n');
}

/* ---------- menu interaktif ---------- */

async function interactiveMenu() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((res) => rl.question(q, (a) => res(String(a || '').trim())));
  console.log('Kyklóo Proxy v' + PKG.version + '\n');
  for (;;) {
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
    case 'dashboard': await actionDashboard(opts); return 0;
    case 'server': actionServer(opts); return 0;
    case 'settings': await actionSettings(opts); return 0;
    case 'autostart': actionAutostart(opts.autostart, opts); return 0;
    case 'reset-password': actionResetPassword(); return 0;
    default: {
      if (!process.stdin.isTTY) {
        // Non-interaktif (pipe/CI): default = dashboard sekali jalan.
        await actionDashboard(opts);
        return 0;
      }
      const mode = await interactiveMenu();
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
  parseArgs, updateEnvFile, resetPassword, healthCheck, waitForServer,
  openBrowser, startServerBackground, startServerForeground,
  actionDashboard, actionServer, actionSettings, actionAutostart, actionResetPassword,
  interactiveMenu, main, SERVER_JS, ROOT
};
