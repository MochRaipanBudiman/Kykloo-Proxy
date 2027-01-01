// lib/auth.js — autentikasi password dashboard (login hanya untuk dashboard/API manajemen;
// token gateway /v1 TIDAK berubah). Hash password: scrypt (bawaan node:crypto, zero-dep).
// Sesi: token stateless bertanda tangan HMAC-SHA256 (sessionSecret di settings.json),
// default 30 hari, dikirim via cookie HttpOnly 'kykloo_session'.
// Ganti password → sessionSecret baru → semua sesi lama gugur (login ulang).
const crypto = require('crypto');

const SESSION_DAYS = Math.max(1, Number(process.env.AUTH_SESSION_DAYS) || 30);
const MIN_PASSWORD_LEN = 8;
const COOKIE_NAME = 'kykloo_session';

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), String(salt), 64).toString('hex');
}

function newSalt() {
  return crypto.randomBytes(16).toString('hex');
}

function createAuth(settings) {
  // settings: instance createSettings (read/write settings.json).

  // Daftar sesi dicabut (logout) — in-memory per proses; sesi stateless tidak
  // bisa dicabut individual tanpa tracking, jadi jti (session id) dilacak di Map.
  const revoked = new Map(); // jti → exp

  function pruneRevoked() {
    const now = Date.now();
    for (const [j, exp] of revoked) if (exp <= now) revoked.delete(j);
  }

  function authData() {
    const data = settings.read();
    return data.auth && typeof data.auth === 'object' ? data.auth : null;
  }

  function isConfigured() {
    const a = authData();
    return !!(a && a.salt && a.hash && a.sessionSecret);
  }

  function setPassword(password) {
    const pw = String(password === undefined || password === null ? '' : password);
    if (pw.length < MIN_PASSWORD_LEN) {
      const e = new Error('panjang password minimal ' + MIN_PASSWORD_LEN + ' karakter');
      e.code = 'WEAK';
      throw e;
    }
    const salt = newSalt();
    const data = settings.read();
    data.auth = {
      salt,
      hash: hashPassword(pw, salt),
      sessionSecret: crypto.randomBytes(32).toString('hex'),
      updatedAt: Date.now()
    };
    settings.write(data);
    return { ok: true, configured: true };
  }

  // Setup first-run: hanya sah bila password belum diset.
  function setupPassword(password) {
    if (isConfigured()) {
      const e = new Error('password sudah diset — pakai change-password');
      e.code = 'ALREADY_SET';
      throw e;
    }
    return setPassword(password);
  }

  function changePassword(currentPassword, newPassword) {
    if (!isConfigured()) {
      const e = new Error('password belum diset');
      e.code = 'NOT_SET';
      throw e;
    }
    const a = authData();
    const got = Buffer.from(hashPassword(String(currentPassword || ''), a.salt), 'hex');
    const want = Buffer.from(String(a.hash), 'hex');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      const e = new Error('password saat ini salah');
      e.code = 'BAD_CURRENT';
      throw e;
    }
    return setPassword(newPassword);
  }

  function verifyPassword(password) {
    const a = authData();
    if (!a || !a.salt || !a.hash) return false;
    const got = Buffer.from(hashPassword(String(password || ''), a.salt), 'hex');
    const want = Buffer.from(String(a.hash), 'hex');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }

  // Sesi stateless: payload.base64url + HMAC base64url (ditandatangani sessionSecret).
  // j = session id acak supaya logout bisa mencabut satu sesi tanpa yang lain.
  // r = 1 bila Remember Me dicentang (cookie persisten); 0 = cookie sesi browser.
  function createSession(client, opts = {}) {
    const a = authData();
    if (!a || !a.sessionSecret) throw new Error('auth belum dikonfigurasi');
    const remember = !!(opts && opts.remember);
    const exp = Date.now() + SESSION_DAYS * 24 * 3600 * 1000;
    const payload = Buffer.from(JSON.stringify({
      c: String(client || 'dashboard'),
      exp,
      v: 1,
      j: crypto.randomBytes(8).toString('hex'),
      r: remember ? 1 : 0
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', a.sessionSecret).update(payload).digest('base64url');
    return payload + '.' + sig;
  }

  function verifySession(token) {
    if (!token || typeof token !== 'string' || !isConfigured()) return null;
    const idx = token.lastIndexOf('.');
    if (idx < 1) return null;
    const payload = token.slice(0, idx);
    const sig = token.slice(idx + 1);
    const a = authData();
    const want = crypto.createHmac('sha256', a.sessionSecret).update(payload).digest();
    let got;
    try { got = Buffer.from(sig, 'base64url'); } catch (e) { return null; }
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    let data;
    try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch (e) { return null; }
    if (!data || typeof data.exp !== 'number' || data.exp < Date.now()) return null;
    if (data.j && revoked.has(data.j)) return null; // sesi dicabut via logout
    return { client: data.c || 'dashboard', exp: data.exp, j: data.j || '', remember: data.r === 1 };
  }

  // Cabut satu sesi (dipanggil endpoint logout).
  function revokeSession(jti) {
    if (!jti) return false;
    pruneRevoked();
    revoked.set(jti, Date.now() + SESSION_DAYS * 24 * 3600 * 1000);
    return true;
  }

  function login(password, opts = {}) {
    if (!verifyPassword(password)) return null;
    return createSession('dashboard', opts);
  }

  // Cookie sesi untuk header Set-Cookie.
  // opts: { remember:true } → cookie persisten Max-Age=30 hari;
  //       { remember:false } → cookie sesi (tanpa Max-Age; hilang saat browser ditutup);
  //       { clear:true } / maxAgeDays=0 → Max-Age=0 (logout).
  function sessionCookie(token, opts) {
    const attrs = ['Path=/', 'SameSite=Lax', 'HttpOnly'];
    let remember = true;
    let clear = false;
    if (opts === undefined) {
      remember = true; // kompatibilitas lama: default persisten 30 hari
    } else if (typeof opts === 'number') {
      if (opts <= 0) clear = true;
      else {
        remember = true;
        attrs.push('Max-Age=' + opts * 86400);
      }
    } else if (opts && typeof opts === 'object') {
      if (opts.clear || opts.maxAgeDays === 0) clear = true;
      else remember = opts.remember !== false;
    }
    if (clear) attrs.push('Max-Age=0');
    else if (remember) attrs.push('Max-Age=' + SESSION_DAYS * 86400);
    return COOKIE_NAME + '=' + encodeURIComponent(token || '') + '; ' + attrs.join('; ');
  }

  // Baca cookie sesi dari header Cookie request.
  function sessionFromReq(req) {
    const cookie = (req && req.headers && req.headers.cookie) || '';
    const m = cookie.match(/(?:^|;\s*)kykloo_session=([^;]+)/);
    return m ? verifySession(decodeURIComponent(m[1])) : null;
  }

  return {
    isConfigured, setupPassword, setPassword, changePassword,
    verifyPassword, createSession, verifySession, revokeSession, login,
    sessionCookie, sessionFromReq,
    SESSION_DAYS, MIN_PASSWORD_LEN, COOKIE_NAME
  };
}

module.exports = { createAuth, hashPassword };