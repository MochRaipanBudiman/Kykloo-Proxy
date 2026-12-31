// lib/log.js — structured logging zero-dep.
// format 'json' (produksi): satu baris JSON per event, mudah dikoleksi ELK/Loki.
// format 'text' (dev): [time] level msg key=value — mudah dibaca manusia.
// Request logging SENGAJA tidak mencatat header/body (potensi secret); hanya
// method, path, status, durationMs, client.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function createLogger(opts = {}) {
  const format = ['json', 'text'].includes(opts.format) ? opts.format : 'text';
  const minLevel = LEVELS[opts.level] !== undefined ? LEVELS[opts.level] : LEVELS.info;
  const base = opts.base || 'kykloo';
  const out = opts.stdout || console.log;
  const errOut = opts.stderr || console.error;

  function emit(level, msg, meta) {
    const lvl = LEVELS[level];
    if (lvl === undefined || lvl < minLevel) return;
    const time = new Date().toISOString();
    const write = (level === 'error' || level === 'warn') ? errOut : out;
    if (format === 'json') {
      const line = { time, level, app: base, msg: String(msg) };
      if (meta && typeof meta === 'object') {
        for (const [k, v] of Object.entries(meta)) {
          if (v !== undefined) line[k] = v;
        }
      }
      write(JSON.stringify(line));
    } else {
      const extra = meta && typeof meta === 'object'
        ? ' ' + Object.entries(meta).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`).join(' ')
        : '';
      write(`[${time}] ${level.toUpperCase().padEnd(5)} ${base} ${msg}${extra}`);
    }
  }

  return {
    format,
    debug: (msg, meta) => emit('debug', msg, meta),
    info: (msg, meta) => emit('info', msg, meta),
    warn: (msg, meta) => emit('warn', msg, meta),
    error: (msg, meta) => emit('error', msg, meta),
    // Middleware request logging: catat method/path/status/durasi tanpa header/body.
    requestLogger() {
      return (req, res, next) => {
        const started = Date.now();
        res.on('finish', () => {
          emit('info', `${req.method} ${req.originalUrl || req.url}`, {
            method: req.method,
            path: req.originalUrl || req.url,
            status: res.statusCode,
            durationMs: Date.now() - started
          });
        });
        next();
      };
    }
  };
}

module.exports = { createLogger, LEVELS };