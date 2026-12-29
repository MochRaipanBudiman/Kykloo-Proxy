// lib/security.js — security headers zero-dep (pengganti ringan helmet).
// CSP sengaja mengizinkan 'unsafe-inline' untuk style & script karena index.html
// memakai inline <style>/<script> dan Google Fonts. Tanpa ini dashboard pecah.
const DEFAULT_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
  "form-action 'self'"
].join('; ');

function createSecurityHeaders(opts = {}) {
  const csp = opts.csp || DEFAULT_CSP;
  const hsts = opts.hsts !== false; // Strict-Transport-Security hanya bermakna di atas TLS
  return function securityHeaders(req, res, next) {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('X-Powered-By', 'kykloo');
    // Hapus header default express yang membocorkan stack.
    res.removeHeader('X-Powered-By');
    res.setHeader('X-Powered-By', 'kykloo');
    if (hsts && req.socket && typeof req.socket.getPeerCertificate === 'function') {
      // Simpel: set HSTS bila request datang via TLS (proxy/TLS terminasi tetap aman).
      const proto = String(req.headers['x-forwarded-proto'] || '');
      if (proto.includes('https') || req.connection?.encrypted) {
        res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
      }
    }
    // API & halaman dashboard: jangan bi intermediaries meng-cache data sensitif.
    if ((req.originalUrl || req.url || '').startsWith('/api')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  };
}

module.exports = { createSecurityHeaders, DEFAULT_CSP };