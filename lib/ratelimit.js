// lib/ratelimit.js — rate limiter fixed-window per-IP, zero-dep.
// Counter disimpan in-memory (single-process; cocok untuk app file-based ini).
// Header mengikuti konvensi umum: X-RateLimit-Limit/Remaining/Reset + Retry-After.
// errorBody opsional: bentuk body 429 bisa disesuaikan per mount (mis. bentuk
// OpenAI untuk /v1). Fixed-window tradeoff: burst legal tepat di batas window
// bisa ditolak — diterima sebagai kesederhanaan zero-dep.
function createRateLimiter(opts = {}) {
  const windowMs = Math.max(1000, Number(opts.windowMs) || 15 * 60 * 1000);
  const max = Math.max(1, Number(opts.max) || 1000);
  const enabled = opts.enabled !== false;
  const keyFn = opts.keyFn || ((req) => req.ip || req.socket?.remoteAddress || 'unknown');
  const errorBody = typeof opts.errorBody === 'function'
    ? opts.errorBody
    : (() => ({ error: 'terlalu banyak permintaan — coba lagi setelah rate limit window' }));
  const buckets = new Map(); // key -> { count, resetAt }

  function sweep(now) {
    // Bersihkan bucket Kadaluarsa sekali sekalian supaya memory tidak tumbuh tanpa batas.
    if (buckets.size > 10000) {
      for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
    }
  }

  function middleware(req, res, next) {
    if (!enabled) return next();
    const now = Date.now();
    sweep(now);
    const key = keyFn(req);
    let b = buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(key, b);
    }
    b.count++;
    const remaining = Math.max(0, max - b.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(b.resetAt / 1000)));
    if (b.count > max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((b.resetAt - now) / 1000))));
      return res.status(429).json(errorBody(req));
    }
    next();
  }

  // Untuk test: reset state tanpa restart proses.
  function reset() { buckets.clear(); }
  function stats() { return { windowMs, max, enabled, tracked: buckets.size }; }

  return { middleware, reset, stats };
}

module.exports = { createRateLimiter };