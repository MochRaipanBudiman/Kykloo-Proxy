// test/test-launcher.mjs — unit test launcher bin/kykloo.js + lib/autostart.js + lib/tray.js.
// Semua sandbox: HOME di /tmp/opencode/kykloo-launcher-test (os.homedir() menghormati $HOME di POSIX).
import { rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';
import { spawn } from 'child_process';
import http from 'http';

const require = createRequire(import.meta.url);
const SB = '/tmp/opencode/kykloo-launcher-test';
rmSync(SB, { recursive: true, force: true });
mkdirSync(SB, { recursive: true });
process.env.HOME = SB; // os.homedir() → sandbox

const launcher = require('../bin/kykloo.js');
const { createAutostart } = require('../lib/autostart.js');
const { createTray, defaultIconPath, resolveSysTray, headlessReason, ensureTrayBinaryExecutable } = require('../lib/tray.js');

let passed = 0;
let failed = 0;
const log = (m) => console.log(m);
const assert = (cond, m) => { if (cond) { passed++; log(`PASS  ${m}`); } else { failed++; log(`FAIL  ${m}`); } };

/* ============ parseArgs ============ */
log('\n--- unit: parseArgs ---');
let a = launcher.parseArgs([]);
assert(a.mode === 'menu' && a.browser === true && a.tray === true, 'L1 tanpa argumen → mode menu, browser+tray aktif');

a = launcher.parseArgs(['--dashboard']);
assert(a.mode === 'dashboard', 'L2 --dashboard → mode dashboard');
a = launcher.parseArgs(['--server']);
assert(a.mode === 'server', 'L3 --server → mode server');
a = launcher.parseArgs(['--terminal']);
assert(a.mode === 'server', 'L4 --terminal alias → mode server');
a = launcher.parseArgs(['--settings']);
assert(a.mode === 'settings', 'L5 --settings → mode settings');
a = launcher.parseArgs(['--autostart', 'on']);
assert(a.mode === 'autostart' && a.autostart === 'on', 'L6 --autostart on');
a = launcher.parseArgs(['--autostart']);
assert(a.mode === 'autostart' && a.autostart === null, 'L7 --autostart tanpa nilai → interaktif (null)');
a = launcher.parseArgs(['--reset-password']);
assert(a.mode === 'reset-password', 'L8 --reset-password');
a = launcher.parseArgs(['--port', '4321']);
assert(a.mode === 'menu' && a.port === 4321 && !a.portError, 'L9 --port 4321 → port=4321');
a = launcher.parseArgs(['--port', 'abc']);
assert(a.portError === true, 'L10 --port non-integer → portError');
a = launcher.parseArgs(['--no-browser', '--no-tray']);
assert(a.browser === false && a.tray === false, 'L11 --no-browser + --no-tray');
a = launcher.parseArgs(['--help']);
assert(a.mode === 'help', 'L12 --help → mode help');
a = launcher.parseArgs(['--version']);
assert(a.mode === 'version', 'L13 --version → mode version');
a = launcher.parseArgs(['--aserbanah']);
assert(Array.isArray(a.unknown) && a.unknown.includes('--aserbanah'), 'L14 flag tak dikenal → unknown');

/* ============ updateEnvFile ============ */
log('\n--- unit: updateEnvFile ---');
const envFile = join(SB, 'proj', '.env');
mkdirSync(join(SB, 'proj'), { recursive: true });
launcher.updateEnvFile(envFile, 'PORT', '4100');
let txt = readFileSync(envFile, 'utf8');
assert(txt.includes('PORT=4100'), 'L15 .env baru → key dibuat');
launcher.updateEnvFile(envFile, 'PORT', '4200');
launcher.updateEnvFile(envFile, 'KEY_HEALTH_ENABLED', 'false');
txt = readFileSync(envFile, 'utf8');
assert(txt.includes('PORT=4200') && txt.includes('KEY_HEALTH_ENABLED=false') && !txt.includes('PORT=4100'), 'L16 update key lama + tambah key baru');
writeFileSync(envFile, '# komentar pengguna\nHOST=0.0.0.0\nPORT=3000\n');
launcher.updateEnvFile(envFile, 'PORT', '3100');
txt = readFileSync(envFile, 'utf8');
assert(txt.includes('# komentar pengguna') && txt.includes('HOST=0.0.0.0') && txt.includes('PORT=3100'), 'L17 komentar & key lain utuh');
let threw = null;
try { launcher.updateEnvFile(envFile, 'PORT X', '1'); } catch (e) { threw = e.message; }
assert(typeof threw === 'string' && threw.includes('tidak valid'), 'L18 nama env invalid → throw');

/* ============ resetPassword ============ */
log('\n--- unit: resetPassword ---');
const setFile = join(SB, 'settings.json');
writeFileSync(setFile, JSON.stringify({
  tokens: { default: 'ir-abc' }, apiToken: 'ir-abc',
  pricing: { 'gpt-4o': { prompt: 2.5, completion: 10 } },
  auth: { salt: 's1', hash: 'h1', sessionSecret: 'x' }
}, null, 2));
let rp = launcher.resetPassword(setFile);
let data = JSON.parse(readFileSync(setFile, 'utf8'));
assert(rp.reset === true && !data.auth && data.tokens.default === 'ir-abc' && data.pricing['gpt-4o'], 'L19 resetPassword: auth hilang, token+pricing utuh');
rp = launcher.resetPassword(join(SB, 'tidak-ada.json'));
assert(rp.reset === false, 'L20 resetPassword file tidak ada → reset=false tanpa crash');

/* ============ autostart ============ */
log('\n--- unit: lib/autostart.js ---');
const auto = createAutostart({ platform: 'linux', home: SB, nodePath: '/usr/bin/node', scriptPath: '/app/bin/kykloo.js' });
assert(auto.status().enabled === false, 'L21 linux: status awal OFF');
let en = auto.enable();
let f = en.file;
assert(en.enabled === true && existsSync(f), 'L22 linux: enable → file dibuat (' + f + ')');
txt = readFileSync(f, 'utf8');
assert(txt.includes('[Desktop Entry]') && txt.includes('Exec="/usr/bin/node" "/app/bin/kykloo.js" --dashboard') && txt.includes('X-GNOME-Autostart-enabled=true'), 'L23 linux: isi .desktop benar');
assert(auto.status().enabled === true, 'L24 linux: status ON setelah enable');
let tg = auto.toggle();
assert(tg.enabled === false && !existsSync(f), 'L25 linux: toggle → disable (file dihapus)');

process.env.APPDATA = join(SB, 'appdata');
const autoWin = createAutostart({ platform: 'win32', nodePath: 'C:\\node\\node.exe', scriptPath: 'C:\\app\\bin\\kykloo.js' });
en = autoWin.enable();
assert(en.enabled === true && en.file.endsWith('kykloo.vbs'), 'L26 windows: enable → kykloo.vbs di folder Startup');
txt = readFileSync(en.file, 'utf8');
assert(txt.includes('CreateObject("Wscript.Shell").Run') && txt.includes('--dashboard') && txt.includes(', 0, False'), 'L27 windows: isi .vbs (run hidden, tanpa jendela)');
assert(autoWin.disable().enabled === false && !existsSync(en.file), 'L28 windows: disable hapus file');

const autoMac = createAutostart({ platform: 'darwin', home: SB, nodePath: '/usr/local/bin/node', scriptPath: '/app/bin/kykloo.js' });
en = autoMac.enable();
assert(en.file.endsWith('ai.kykloo.proxy.plist'), 'L29 macos: enable → plist LaunchAgents');
txt = readFileSync(en.file, 'utf8');
assert(txt.includes('<key>RunAtLoad</key>') && txt.includes('<string>--dashboard</string>') && txt.includes('ai.kykloo.proxy'), 'L30 macos: isi plist benar');

/* ============ tray (degradasi anggun) ============ */
log('\n--- unit: lib/tray.js ---');
class FakeTray {
  constructor(cfg) { this.cfg = cfg; this._onClick = null; this.actions = []; }
  onClick(fn) { this._onClick = fn; }
  sendAction(a) { this.actions.push(a); }
  static get separator() { return { title: '<SEPARATOR>', tooltip: '' }; }
}
const iconPath = join(ROOT_OF_REPO(), 'public', 'kykloo-tray.png');
function ROOT_OF_REPO() { return process.cwd(); }

let openCount = 0;
let trayRes = createTray({ systray: FakeTray, iconPath, autostartEnabled: false, onOpen: () => { openCount++; } });
assert(trayRes.ok === true && trayRes.tray, 'L31 tray: factory injectable → ok');
const menu = trayRes.tray.cfg.menu;
assert(menu.icon.endsWith('kykloo-tray.png') && menu.items.some(i => i.title === 'Buka Dashboard') && menu.items.some(i => i.title === 'Keluar'), 'L32 tray: menu items (Buka Dashboard..Keluar)');
assert(menu.items.find(i => i.title === 'Autostart: OFF'), 'L33 tray: label autostart OFF awal');
// Simulasi klik dari host tray:
trayRes.tray._onClick({ item: menu.items.find(i => i.title === 'Buka Dashboard') });
assert(openCount === 1, 'L34 tray: klik item → callback onOpen terpanggil');
trayRes.updateAutostartLabel(true);
assert(menu.items.find(i => /^Autostart:/.test(i.title)).title === 'Autostart: ON' && trayRes.tray.actions.some(a => a.type === 'update-item'), 'L35 tray: updateAutostartLabel → title + sendAction');

class BrokenTray { constructor() { throw new Error('no tray host'); } }
trayRes = createTray({ systray: BrokenTray, iconPath });
assert(trayRes.ok === false && /no tray host/.test(trayRes.reason), 'L36 tray: constructor gagal → ok:false + reason (degradasi)');
trayRes = createTray({ systray: FakeTray, iconPath: join(SB, 'tidak-ada.png') });
assert(trayRes.ok === false && /icon tray tidak ditemukan/.test(trayRes.reason), 'L37 tray: icon hilang → ok:false + reason');

// export systray2 adalah { default: SysTray } — resolve harus dukung semua bentuk.
function FnTray() {}
assert(
  resolveSysTray(FnTray) === FnTray && resolveSysTray({ default: FnTray }) === FnTray &&
  resolveSysTray({ SysTray: FnTray }) === FnTray && resolveSysTray(null) === null && resolveSysTray({}) === null,
  'L37a resolveSysTray: function / {default} / {SysTray} / null'
);
assert(
  defaultIconPath('win32').endsWith('kykloo-tray.ico') &&
  defaultIconPath('linux').endsWith('kykloo-tray.png') &&
  defaultIconPath('darwin').endsWith('kykloo-tray.png'),
  'L37b defaultIconPath: Windows .ico, Linux/macOS .png'
);
assert(
  /headless/i.test(headlessReason({}, 'linux')) &&
  headlessReason({ DISPLAY: ':0' }, 'linux') === '' &&
  headlessReason({ WAYLAND_DISPLAY: 'wayland-1' }, 'linux') === '' &&
  headlessReason({}, 'win32') === '' && headlessReason({}, 'darwin') === '',
  'L37c headlessReason: Linux tanpa DISPLAY/WAYLAND headless, Windows/macOS tidak'
);
trayRes = createTray({ platform: 'linux', env: {} });
assert(trayRes.ok === false && /headless/i.test(trayRes.reason || ''), 'L37d createTray modul asli tanpa display → ok:false headless (tanpa spawn binary)');
{
  const err = ensureTrayBinaryExecutable(process.platform);
  const fsmod = await import('fs');
  const pathmod = await import('path');
  const binDir = pathmod.join(process.cwd(), 'node_modules', 'systray2', 'traybin');
  const binName = process.platform === 'darwin' ? 'tray_darwin_release' : (process.platform === 'win32' ? 'tray_windows_release.exe' : 'tray_linux_release');
  const mode = fsmod.existsSync(pathmod.join(binDir, binName)) ? (fsmod.statSync(pathmod.join(binDir, binName)).mode & 0o777) : 0;
  assert(err === '' && (process.platform === 'win32' || (mode & 0o111) !== 0), 'L37d2 ensureTrayBinaryExecutable: binary tray executable (fix EACCES spawn)');
}

class LifeTray extends FakeTray {
  constructor(cfg) { super(cfg); this.killed = 0; this.killFlag = null; }
  ready() { return Promise.resolve(); }
  kill(flag) { this.killed++; this.killFlag = flag; return Promise.resolve(); }
}
let lifeCallbacks = { restart: 0, toggle: 0, quit: 0 };
trayRes = createTray({
  systray: LifeTray, iconPath, tooltip: 'Custom tooltip', autostartEnabled: true,
  onRestart: () => { lifeCallbacks.restart++; },
  onToggleAutostart: () => { lifeCallbacks.toggle++; },
  onQuit: () => { lifeCallbacks.quit++; }
});
assert((await trayRes.ready) === true && trayRes.tray.cfg.menu.tooltip === 'Custom tooltip', 'L37e ready() promise true + tooltip bisa dioverride');
const lifeMenu = trayRes.tray.cfg.menu;
assert(lifeMenu.items.find(i => i.title === 'Autostart: ON') && lifeMenu.items.some(i => i.title === '<SEPARATOR>'), 'L37f label awal autostart ON + separator menu');
trayRes.tray._onClick({ item: lifeMenu.items.find(i => i.title === 'Restart Server') });
trayRes.tray._onClick({ item: lifeMenu.items.find(i => /^Autostart:/.test(i.title)) });
trayRes.tray._onClick({ item: lifeMenu.items.find(i => i.title === 'Keluar') });
assert(lifeCallbacks.restart === 1 && lifeCallbacks.toggle === 1 && lifeCallbacks.quit === 1, 'L37g klik Restart / Autostart / Keluar memanggil callback');
await trayRes.close();
await trayRes.close();
assert(trayRes.tray.killed === 1 && trayRes.tray.killFlag === false, 'L37h close() idempoten → kill(false) sekali');

class RejectReadyTray extends FakeTray {
  constructor(cfg) { super(cfg); this.killed = 0; }
  ready() { return Promise.reject(new Error('tray host tidak ada')); }
  kill() { this.killed++; return Promise.resolve(); }
}
trayRes = createTray({ systray: RejectReadyTray, iconPath });
assert((await trayRes.ready) === false && trayRes.tray.killed >= 1, 'L37i ready() reject → false + binary tray dimatikan');

// Server sebagai pemilik tray: KYKLOO_NO_TRAY=1 dan --no-tray → log "tray disabled", tanpa spawn tray.
async function waitHttp(port, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { const r = await fetch(`http://127.0.0.1:${port}/health`); if (r.ok) return true; } catch (e) { /* belum siap */ }
    await new Promise(r => setTimeout(r, 120));
  }
  return false;
}
async function checkServerTrayDisabled(port, extraArgs, envExtra) {
  const srvSb = join(SB, 'srv-' + port);
  rmSync(srvSb, { recursive: true, force: true });
  mkdirSync(srvSb, { recursive: true });
  const env = {
    ...process.env, HOME: srvSb, XDG_CONFIG_HOME: join(srvSb, 'xdg'),
    PORT: String(port), POOLS_PATH: join(srvSb, 'pools.json'), SETTINGS_PATH: join(srvSb, 'settings.json'),
    USAGE_PATH: join(srvSb, 'usage.jsonl'), KEY_HEALTH_ENABLED: 'false',
    UPDATE_CHECK_ENABLED: 'false', KYKLOO_PID_FILE: join(srvSb, 'kykloo.pid'),
    ...envExtra
  };
  if (!('KYKLOO_NO_TRAY' in envExtra)) delete env.KYKLOO_NO_TRAY;
  if (!('NODE_ENV' in envExtra)) delete env.NODE_ENV;
  const child = spawn(process.execPath, ['server.js', ...extraArgs], { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += String(d); });
  child.stderr.on('data', d => { out += String(d); });
  const up = await waitHttp(port);
  await new Promise(r => setTimeout(r, 150));
  child.kill('SIGKILL');
  await new Promise(r => child.once('exit', r));
  return { up, out };
}
{
  const e1 = await checkServerTrayDisabled(3984, [], { KYKLOO_NO_TRAY: '1' });
  assert(e1.up && /tray disabled/.test(e1.out) && /KYKLOO_NO_TRAY/.test(e1.out), 'L37j server: KYKLOO_NO_TRAY=1 → tray disabled (log menyebut alasan)');
  const e2 = await checkServerTrayDisabled(3985, ['--no-tray'], {});
  assert(e2.up && /tray disabled/.test(e2.out) && /--no-tray/.test(e2.out), 'L37k server: argumen --no-tray → tray disabled (log menyebut alasan)');
}

/* ============ healthCheck / actionSettings non-interaktif ============ */
log('\n--- unit: healthCheck + actionSettings ---');
const mini = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"status":"ok"}'); });
await new Promise(r => mini.listen(3992, '127.0.0.1', r));
let h = await launcher.healthCheck(3992, '127.0.0.1');
assert(h.ok === true && h.status === 200, 'L38 healthCheck: server 200 → ok');
h = await launcher.healthCheck(3991, '127.0.0.1', 600);
assert(h.ok === false, 'L39 healthCheck: port mati → ok=false');
mini.close();

// actionSettings non-interaktif: tampilkan settings tanpa prompt.
const savedPortEnv = process.env.PORT;
delete process.env.PORT;
const logs = [];
const origLog = console.log;
console.log = (...args) => logs.push(args.join(' '));
const asRes = await launcher.actionSettings({ interactive: false });
console.log = origLog;
assert(asRes.ok === true && asRes.interactive === false, 'L40 actionSettings non-interaktif → ok');
assert(logs.some(l => l.includes('PORT=27110')) && logs.some(l => l.includes('Autostart:')), 'L41 actionSettings: menampilkan port default 27110 + status autostart');

// Override PORT lewat env tetap dihormati.
logs.length = 0;
process.env.PORT = '3333';
console.log = (...args) => logs.push(args.join(' '));
const asRes2 = await launcher.actionSettings({ interactive: false });
console.log = origLog;
if (savedPortEnv === undefined) delete process.env.PORT; else process.env.PORT = savedPortEnv;
assert(asRes2.ok === true && logs.some(l => l.includes('PORT=3333')), 'L41b actionSettings: override PORT env dihormati');

log(`\n=== HASIL LAUNCHER: ${passed} PASS, ${failed} FAIL ===`);
process.exit(failed ? 1 : 0);
