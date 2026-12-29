// test/test-launcher.mjs — unit test launcher bin/kykloo.js + lib/autostart.js + lib/tray.js.
// Semua sandbox: HOME di /tmp/opencode/kykloo-launcher-test (os.homedir() menghormati $HOME di POSIX).
import { rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';
import http from 'http';

const require = createRequire(import.meta.url);
const SB = '/tmp/opencode/kykloo-launcher-test';
rmSync(SB, { recursive: true, force: true });
mkdirSync(SB, { recursive: true });
process.env.HOME = SB; // os.homedir() → sandbox

const launcher = require('../bin/kykloo.js');
const { createAutostart } = require('../lib/autostart.js');
const { createTray } = require('../lib/tray.js');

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
const logs = [];
const origLog = console.log;
console.log = (...args) => logs.push(args.join(' '));
const asRes = await launcher.actionSettings({ interactive: false });
console.log = origLog;
assert(asRes.ok === true && asRes.interactive === false, 'L40 actionSettings non-interaktif → ok');
assert(logs.some(l => l.includes('PORT=3000')) && logs.some(l => l.includes('Autostart:')), 'L41 actionSettings: menampilkan port + status autostart');

log(`\n=== HASIL LAUNCHER: ${passed} PASS, ${failed} FAIL ===`);
process.exit(failed ? 1 : 0);
