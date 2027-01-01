// test/test-auth.mjs — auth dashboard: password scrypt + sesi HMAC (unit) dan
// penegakan middleware/endpoint (integrasi, server sandbox port 3993).
// Sandbox: HOME/XDG/POOLS/SETTINGS/USAGE di /tmp — tidak menyentuh config asli.
import { spawn } from 'child_process';
import { rmSync, mkdirSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';
import crypto from 'crypto';
import net from 'net';

const require = createRequire(import.meta.url);
const { createAuth } = require('../lib/auth.js');

const PORT = 3993;
const SANDBOX = '/tmp/opencode/kykloo-auth-test';
const ROOT = process.cwd();

let passed = 0;
let failed = 0;
const log = (m) => console.log(m);
const assert = (cond, m) => { if (cond) { passed++; log(`PASS  ${m}`); } else { failed++; log(`FAIL  ${m}`); } };

/* ============ Bag 1: unit (tanpa server) ============ */
function unitTests() {
  log('\n--- unit: lib/auth.js ---');
  // Stub settings in-memory (read/write seperti lib/settings.js).
  const mem = { data: {} };
  const stub = {
    read: () => JSON.parse(JSON.stringify(mem.data)),
    write: (d) => { mem.data = JSON.parse(JSON.stringify(d)); }
  };
  const auth = createAuth(stub);

  let threw = null;
  try { auth.setPassword('pendek'); } catch (e) { threw = e.code; }
  assert(threw === 'WEAK', 'U1 password < 8 karakter → WEAK (' + threw + ')');

  const r = auth.setupPassword('rahasia123');
  assert(r.ok === true && auth.isConfigured(), 'U2 setupPassword ok → configured');

  threw = null;
  try { auth.setupPassword('lainnya123'); } catch (e) { threw = e.code; }
  assert(threw === 'ALREADY_SET', 'U3 setupPassword kedua → ALREADY_SET (' + threw + ')');

  assert(auth.verifyPassword('rahasia123') === true && auth.verifyPassword('salah12345') === false, 'U4 verifyPassword benar/salah');

  threw = null;
  try { auth.changePassword('salah12345', 'passwordbaru'); } catch (e) { threw = e.code; }
  assert(threw === 'BAD_CURRENT', 'U5 changePassword current salah → BAD_CURRENT (' + threw + ')');

  const before = JSON.parse(JSON.stringify(mem.data.auth));
  auth.changePassword('rahasia123', 'passwordbaru');
  const after = mem.data.auth;
  assert(after.hash !== before.hash && after.salt !== before.salt && after.sessionSecret !== before.sessionSecret,
    'U6 changePassword ok → hash/salt/sessionSecret baru');
  assert(auth.verifyPassword('passwordbaru') === true, 'U7 password baru terverifikasi');

  const tok = auth.createSession('dashboard');
  const sess = auth.verifySession(tok);
  assert(sess && sess.client === 'dashboard' && sess.exp > Date.now(), 'U8 createSession/verifySession round-trip');

  const parts = tok.split('.');
  const tampered = parts[0] + '.' + Buffer.from('bandatangan-palsu-0123456789abcdef').toString('base64url');
  assert(auth.verifySession(tampered) === null, 'U9 signature dipalsukan → null');

  // Sesi kedaluwarsa: payload exp lampau, ditandatangani secret asli.
  const expPayload = Buffer.from(JSON.stringify({ c: 'dashboard', exp: Date.now() - 1000, v: 1 })).toString('base64url');
  const expSig = crypto.createHmac('sha256', mem.data.auth.sessionSecret).update(expPayload).digest('base64url');
  assert(auth.verifySession(expPayload + '.' + expSig) === null, 'U10 sesi kedaluwarsa → null');

  const req = { headers: { cookie: 'other=1; kykloo_session=' + encodeURIComponent(tok) + '; x=2' } };
  const fromReq = auth.sessionFromReq(req);
  assert(fromReq && fromReq.client === 'dashboard', 'U11 sessionFromReq baca cookie ganda');
  assert(auth.sessionFromReq({ headers: { cookie: '' } }) === null, 'U12 tanpa cookie → null');

  assert(auth.login('passwordbaru') !== null && auth.login('salah12345') === null, 'U13 login benar → token, salah → null');

  // Remember Me: claim r di payload + cookie persisten vs cookie sesi.
  const tokRemember = auth.createSession('dashboard', { remember: true });
  const sessRemember = auth.verifySession(tokRemember);
  const sessDefault = auth.verifySession(auth.createSession('dashboard'));
  assert(sessRemember && sessRemember.remember === true && sessDefault && sessDefault.remember === false, 'U14 createSession default remember=false, remember=true → verifySession.remember');
  const tokLoginRemember = auth.login('passwordbaru', { remember: true });
  const sessLoginRemember = auth.verifySession(tokLoginRemember);
  assert(sessLoginRemember && sessLoginRemember.remember === true, 'U15 login(password, { remember:true }) → sesi remember');

  const cRemember = auth.sessionCookie('tok', { remember: true });
  const cSession = auth.sessionCookie('tok', { remember: false });
  const cClear = auth.sessionCookie('', { clear: true });
  const cDefault = auth.sessionCookie('tok');
  const cLegacyDays = auth.sessionCookie('tok', 5);
  const cLegacyZero = auth.sessionCookie('', 0);
  assert(/Max-Age=2592000/.test(cRemember) && /HttpOnly/.test(cRemember) && /SameSite=Lax/.test(cRemember), 'U16 cookie remember=true → Max-Age 30 hari + HttpOnly + SameSite=Lax');
  assert(!/Max-Age/.test(cSession) && cSession.startsWith('kykloo_session=tok;'), 'U17 cookie remember=false → cookie sesi tanpa Max-Age');
  assert(/Max-Age=0/.test(cClear), 'U18 cookie clear → Max-Age=0');
  assert(/Max-Age=2592000/.test(cDefault) && /Max-Age=432000/.test(cLegacyDays) && /Max-Age=0/.test(cLegacyZero), 'U19 kompat lama: sessionCookie(token) 30 hari, (token,5)=5 hari, (token,0)=hapus');
}

/* ============ Bag 2: integrasi (server sandbox) ============ */
function waitPort(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    (function tryConnect() {
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(); });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > deadline) reject(new Error('port ' + port + ' tidak terbuka'));
        else setTimeout(tryConnect, 150);
      });
    })();
  });
}

function baseEnv(overrides = {}) {
  return {
    ...process.env,
    HOME: SANDBOX,
    XDG_CONFIG_HOME: join(SANDBOX, 'xdg'),
    OPENCODE_CONFIG: join(SANDBOX, 'xdg', 'opencode', 'opencode.json'),
    KILO_CONFIG: join(SANDBOX, 'xdg', 'kilo', 'kilo.json'),
    PORT: String(PORT),
    POOLS_PATH: join(SANDBOX, 'pools.json'),
    SETTINGS_PATH: join(SANDBOX, 'settings.json'),
    USAGE_PATH: join(SANDBOX, 'usage.jsonl'),
    KEY_HEALTH_ENABLED: 'false',
    KYKLOO_NO_TRAY: '1',
    UPDATE_CHECK_ENABLED: 'false',
    KYKLOO_PID_FILE: join(SANDBOX, 'kykloo.pid'),
    ...overrides
  };
}

function cookieOf(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
  const first = list[0] || '';
  const m = first.match(/kykloo_session=([^;]+)/);
  return m ? m[1] : '';
}

async function integrationTests() {
  log('\n--- integrasi: middleware + endpoint auth ---');
  const env = baseEnv();
  delete env.NODE_ENV;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = [];
  srv.stdout.on('data', (d) => logs.push(d.toString()));
  srv.stderr.on('data', (d) => logs.push(d.toString()));
  await waitPort(PORT);
  const BASE = 'http://127.0.0.1:' + PORT;

  try {
    // --- first-run: belum ada password → semua terbuka ---
    let r = await fetch(BASE + '/api/auth/status');
    let j = await r.json();
    assert(r.status === 200 && j.configured === false && j.authenticated === false, 'I1 status first-run: configured=false');
    assert(j.minPasswordLength === 8 && typeof j.sessionDays === 'number', 'I2 status memuat minPasswordLength=8 + sessionDays');

    r = await fetch(BASE + '/api/pools');
    assert(r.status === 200, 'I3 first-run: /api terbuka tanpa password (200)');

    r = await fetch(BASE + '/');
    assert(r.status === 200 && (r.headers.get('content-type') || '').includes('html'), 'I4 first-run: dashboard terbuka (200 html)');

    // --- setup password ---
    r = await fetch(BASE + '/api/auth/setup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'pendek' })
    });
    assert(r.status === 400, 'I5 setup password lemah → 400');

    r = await fetch(BASE + '/api/auth/setup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'rahasia-dashboard-1' })
    });
    const cookie = cookieOf(r);
    const sj = await r.json();
    const scSetup = r.headers.get('set-cookie') || '';
    assert(r.status === 200 && sj.ok === true && cookie.length > 20, 'I6 setup password kuat → 200 + cookie sesi');
    assert(scSetup.includes('HttpOnly') && scSetup.includes('SameSite=Lax'), 'I7 cookie: HttpOnly + SameSite=Lax');
    assert(sj.remember === false && !/Max-Age/.test(scSetup), 'I7b setup default tanpa remember → cookie sesi (tanpa Max-Age)');

    r = await fetch(BASE + '/api/auth/setup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'lainnya12345' })
    });
    assert(r.status === 409, 'I8 setup kedua (sudah diset) → 409');

    // --- penegakan setelah password diset ---
    r = await fetch(BASE + '/api/pools');
    let ej = await r.json();
    assert(r.status === 401 && ej.error && ej.error.code === 'login_required', 'I9 /api tanpa cookie → 401 login_required');

    r = await fetch(BASE + '/api/pools', { headers: { cookie: 'kykloo_session=' + cookie } });
    assert(r.status === 200, 'I10 /api dengan cookie sesi → 200');

    r = await fetch(BASE + '/', { redirect: 'manual' });
    assert(r.status === 302 && (r.headers.get('location') || '').startsWith('/login'), 'I11 dashboard HTML tanpa cookie → 302 /login');

    r = await fetch(BASE + '/', { headers: { cookie: 'kykloo_session=' + cookie }, redirect: 'manual' });
    assert(r.status === 200, 'I12 dashboard HTML dengan cookie → 200');

    r = await fetch(BASE + '/login');
    const loginHtml = await r.text();
    assert(r.status === 200 && (r.headers.get('content-type') || '').includes('html') && /type="password"/.test(loginHtml), 'I13 /login → 200 html dengan form password');
    assert(/name="remember"/.test(loginHtml) && /Remember Me/i.test(loginHtml), 'I13b /login memuat checkbox Remember Me (default tidak dicentang)');

    r = await fetch(BASE + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'password-salah' })
    });
    ej = await r.json();
    assert(r.status === 401 && ej.error && ej.error.code === 'invalid_password', 'I14 login password salah → 401 invalid_password');

    r = await fetch(BASE + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'rahasia-dashboard-1' })
    });
    const cookie2 = cookieOf(r);
    const scLoginSession = r.headers.get('set-cookie') || '';
    assert(r.status === 200 && cookie2.length > 20, 'I15 login password benar → 200 + cookie baru');
    assert(!/Max-Age/.test(scLoginSession), 'I15b login tanpa remember → cookie sesi (tanpa Max-Age)');

    // login Remember Me → cookie persisten 30 hari
    r = await fetch(BASE + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'rahasia-dashboard-1', remember: true })
    });
    const cookieR = cookieOf(r);
    const scLoginRemember = r.headers.get('set-cookie') || '';
    const jr = await r.json();
    assert(r.status === 200 && cookieR.length > 20 && jr.remember === true && /Max-Age=2592000/.test(scLoginRemember), 'I15c login remember=true → cookie persisten Max-Age 30 hari');
    const stR = await (await fetch(BASE + '/api/auth/status', { headers: { cookie: 'kykloo_session=' + cookieR } })).json();
    const stNo = await (await fetch(BASE + '/api/auth/status', { headers: { cookie: 'kykloo_session=' + cookie2 } })).json();
    assert(stR.authenticated === true && stR.remember === true && stNo.authenticated === true && stNo.remember === false, 'I15d status: sesi remember=true vs sesi biasa=false');

    // --- gateway /v1 tidak terpengaruh password ---
    const info = await (await fetch(BASE + '/api/auth/status')).json(); // status bebas akses
    assert(info.configured === true, 'I16 /api/auth/status tetap bebas akses setelah configured');
    // Token gateway: buat pool via cookie lalu pakai token /v1 tanpa cookie.
    await fetch(BASE + '/api/pools', {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie: 'kykloo_session=' + cookie2 },
      body: JSON.stringify({ name: 'auth-pool', baseURL: 'http://127.0.0.1:9/v1', keys: ['sk-test'] })
    });
    const tokRes = await fetch(BASE + '/api/cli-info', { headers: { cookie: 'kykloo_session=' + cookie2 } });
    const tokJson = await tokRes.json();
    const gwToken = tokJson.tokens && tokJson.tokens.default;
    r = await fetch(BASE + '/v1/models', { headers: { Authorization: 'Bearer ' + gwToken } });
    assert(r.status === 200, 'I17 /v1/models dengan token gateway (tanpa cookie sesi) → 200');

    // --- ganti password ---
    r = await fetch(BASE + '/api/auth/password', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', cookie: 'kykloo_session=' + cookie2 },
      body: JSON.stringify({ currentPassword: 'salah1234567', newPassword: 'password-baru-99' })
    });
    assert(r.status === 401, 'I18 ganti password dengan current salah → 401');

    r = await fetch(BASE + '/api/auth/password', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', cookie: 'kykloo_session=' + cookie2 },
      body: JSON.stringify({ currentPassword: 'rahasia-dashboard-1', newPassword: 'password-baru-99' })
    });
    const cookie3 = cookieOf(r);
    const scChange = r.headers.get('set-cookie') || '';
    assert(r.status === 200 && cookie3.length > 20, 'I19 ganti password benar → 200 + cookie baru');
    assert(!/Max-Age/.test(scChange), 'I19b ganti password dari sesi biasa → cookie baru tetap cookie sesi (tanpa Max-Age)');

    r = await fetch(BASE + '/api/pools', { headers: { cookie: 'kykloo_session=' + cookie2 } });
    assert(r.status === 401, 'I20 cookie lama gugur setelah ganti password (sessionSecret baru)');

    r = await fetch(BASE + '/api/pools', { headers: { cookie: 'kykloo_session=' + cookie3 } });
    assert(r.status === 200, 'I21 cookie baru setelah ganti password → 200');

    // --- logout ---
    r = await fetch(BASE + '/api/auth/logout', { method: 'POST', headers: { cookie: 'kykloo_session=' + cookie3 } });
    const sc = r.headers.get('set-cookie') || '';
    assert(r.status === 200 && /Max-Age=0/.test(sc), 'I22 logout → cookie Max-Age=0');

    r = await fetch(BASE + '/api/pools', { headers: { cookie: 'kykloo_session=' + cookie3 } });
    assert(r.status === 401, 'I23 setelah logout → /api 401 lagi');

    r = await fetch(BASE + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'password-baru-99', remember: true })
    });
    const cookieR2 = cookieOf(r);
    assert(r.status === 200 && /Max-Age=2592000/.test(r.headers.get('set-cookie') || ''), 'I24 login ulang dengan password baru + remember → 200 + cookie persisten');

    // ganti password dari sesi Remember Me → mode remember dipertahankan
    r = await fetch(BASE + '/api/auth/password', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', cookie: 'kykloo_session=' + cookieR2 },
      body: JSON.stringify({ currentPassword: 'password-baru-99', newPassword: 'password-baru-100' })
    });
    const cookieR3 = cookieOf(r);
    const jp = await r.json();
    assert(r.status === 200 && jp.remember === true && /Max-Age=2592000/.test(r.headers.get('set-cookie') || ''), 'I24b ganti password dari sesi Remember Me → cookie baru tetap persisten 30 hari');
    const stR3 = await (await fetch(BASE + '/api/auth/status', { headers: { cookie: 'kykloo_session=' + cookieR3 } })).json();
    assert(stR3.authenticated === true && stR3.remember === true, 'I24c sesi setelah ganti password tetap remember=true');

    // --- persistensi: settings.json memuat auth, token tetap ada ---
    const settingsFile = JSON.parse(readFileSync(join(SANDBOX, 'settings.json'), 'utf8'));
    assert(settingsFile.auth && settingsFile.auth.salt && settingsFile.auth.hash && settingsFile.auth.sessionSecret, 'I25 settings.json: blok auth persisten');
    assert(settingsFile.tokens && settingsFile.tokens.default, 'I26 settings.json: token gateway tetap setelah auth');
  } finally {
    srv.kill('SIGKILL');
  }
}

/* ============ runner ============ */
rmSync(SANDBOX, { recursive: true, force: true });
mkdirSync(SANDBOX, { recursive: true });
mkdirSync(join(SANDBOX, 'xdg'), { recursive: true });

unitTests();
await integrationTests();

log(`\n=== HASIL AUTH: ${passed} PASS, ${failed} FAIL ===`);
process.exit(failed ? 1 : 0);
