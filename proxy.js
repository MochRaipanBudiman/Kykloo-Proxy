// proxy.js — alias tipis gateway saja (tanpa dashboard), default port 4000.
// Inti routing ada di lib/gateway.js; server.js sudah melayani /v1 sekaligus.
// Production-ready: health check, structured logging, rate limit, security
// headers, graceful shutdown — konsisten dengan server.js.
const express = require('express');
const http = require('http');
const path = require('path');
const { createPoolStore } = require('./lib/store');
const { createSettings } = require('./lib/settings');
const { createUsage } = require('./lib/usage');
const { createGateway } = require('./lib/gateway');
const { loadConfig } = require('./lib/config');
const { createLogger } = require('./lib/log');
const { createRateLimiter } = require('./lib/ratelimit');
const { createSecurityHeaders } = require('./lib/security');
const { createMetricsHandler } = require('./lib/metrics');

const config = loadConfig();
const log = createLogger({ format: config.logFormat });
const APP_VERSION = require('./package.json').version;

const PORT = config.proxyPort;
const HOST = process.env.HOST || '127.0.0.1';
const POOLS_PATH = process.env.POOLS_PATH ? path.resolve(process.env.POOLS_PATH) : path.join(__dirname, 'pools.json');
const SETTINGS_PATH = process.env.SETTINGS_PATH ? path.resolve(process.env.SETTINGS_PATH) : path.join(__dirname, 'settings.json');
const USAGE_PATH = process.env.USAGE_PATH ? path.resolve(process.env.USAGE_PATH) : path.join(__dirname, 'usage.jsonl');

const store = createPoolStore(POOLS_PATH, { maxBackups: config.backupMax });
const settings = createSettings(SETTINGS_PATH, { maxBackups: config.backupMax });
const usage = createUsage({ filePath: USAGE_PATH });
const gateway = createGateway({ store, settings, usage });

const app = express();
app.use(express.json({ limit: '25mb' }));
app.use(createSecurityHeaders());
if (config.logRequests) app.use(log.requestLogger());
// Trust proxy: sama seperti server.js — req.ip mengikuti X-Forwarded-For bila di-set.
if (config.trustProxy !== undefined) app.set('trust proxy', config.trustProxy);
// /v1: bentuk error 429 ikut konvensi OpenAI.
const gateLimiter = createRateLimiter({
  enabled: config.rateLimitEnabled,
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitGateMax,
  errorBody: () => ({ error: { message: 'terlalu banyak permintaan — coba lagi setelah rate limit window', type: 'api_error', code: 'rate_limit_exceeded' } })
});
app.use('/v1', gateLimiter.middleware);

// Health check untuk proxy/gateway-only.
app.get('/health', (req, res) => {
  const checks = {};
  let ok = true;
  try {
    const pools = store.read().pools;
    checks.pools = { status: 'ok', count: Object.keys(pools).length };
  } catch (e) {
    checks.pools = { status: 'error', message: String(e && e.message || e) };
    ok = false;
  }
  try {
    settings.read();
    checks.settings = { status: 'ok' };
  } catch (e) {
    checks.settings = { status: 'error', message: String(e && e.message || e) };
    ok = false;
  }
  const status = ok ? 'ok' : 'degraded';
  res.status(ok ? 200 : 503).json({
    status,
    app: 'kykloo-proxy',
    version: APP_VERSION,
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    checks
  });
});

// Metrics Prometheus (sama bentuknya dengan server.js — lib/metrics bersama).
app.get('/metrics', createMetricsHandler({ store, usage, version: APP_VERSION }));

app.use('/v1', gateway.router);
app.use((err, req, res, next) => {
  if (res.headersSent) return res.destroy();
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: { message: 'JSON permintaan tidak valid', type: 'invalid_request_error' } });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: { message: 'body permintaan terlalu besar', type: 'invalid_request_error' } });
  log.error('proxy request error', { path: req.originalUrl || req.url, message: String((err && err.message) || 'kesalahan server') });
  res.status(500).json({ error: { message: (err && err.message) || 'kesalahan server', type: 'api_error' } });
});

const server = http.createServer(app);
server.listen(PORT, HOST, () => {
  settings.read();
  log.info('kykloo-proxy started', {
    version: APP_VERSION,
    env: config.envName,
    url: `http://${HOST}:${PORT}/v1`,
    pools: POOLS_PATH,
    usage: USAGE_PATH
  });
});
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    log.error('port in use', { port: PORT, hint: `PROXY_PORT=${PORT + 1} npm run proxy` });
    process.exit(1);
  }
  throw err;
});

// Graceful shutdown (sama seperti server.js): force-exit setelah 10s.
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('shutdown started', { signal });
  const force = setTimeout(() => {
    log.warn('shutdown forced after 10s', { signal, reason: 'koneksi masih terbuka' });
    process.exit(0);
  }, 10000);
  force.unref();
  server.close((err) => {
    if (err) {
      log.error('server close error', { message: String(err && err.message || err) });
      process.exit(1);
    }
    clearTimeout(force);
    log.info('shutdown complete', { signal });
    process.exit(0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));