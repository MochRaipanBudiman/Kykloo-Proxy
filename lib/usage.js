// lib/usage.js — log pemakaian token per request ke usage.jsonl (append-only, nol dependensi).
// Satu baris = satu request /v1/chat/completions. Rotasi sederhana saat ukuran melewati batas.
const fs = require('fs');
const path = require('path');

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const RANGES = ['today', '24h', '7d', '30d', 'all'];
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const RECENT_LIMIT = 30;

function ceilDiv4(chars) {
  return Math.max(0, Math.ceil(chars / 4));
}

function sumField(list, field) {
  let total = 0;
  for (const item of list) total += Number(item[field]) || 0;
  return total;
}

function avgField(list, field) {
  let total = 0, n = 0;
  for (const item of list) {
    const v = Number(item[field]);
    if (Number.isFinite(v) && v >= 0) { total += v; n++; }
  }
  return n ? Math.round(total / n) : 0;
}

function round4(v) { return Math.round((Number(v) || 0) * 1e4) / 1e4; }

// Estimasi biaya satu event (USD): harga diambil dari peta pricing (kunci = nama
// model upstream `ev.model`, fallback `ev.modelId`); harga = USD per 1 juta token.
// Model tanpa harga → 0 (tidak ditebak/dianggap gratis diam-diam; hitung via priced/unpriced).
function evCost(ev, pricing) {
  if (!pricing || typeof pricing !== 'object') return 0;
  const entry = pricing[ev.model] || pricing[ev.modelId];
  if (!entry) return 0;
  const prompt = Number(entry.prompt) || 0;
  const completion = Number(entry.completion) || 0;
  return ((Number(ev.prompt_tokens) || 0) * prompt + (Number(ev.completion_tokens) || 0) * completion) / 1e6;
}

function startOfLocalDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfLocalHour(ms) {
  const d = new Date(ms);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

function rangeWindow(range, now) {
  switch (range) {
    case 'today': return { start: startOfLocalDay(now), end: now, bucket: 'hour', step: HOUR_MS };
    case '24h': return { start: startOfLocalHour(now) - 23 * HOUR_MS, end: now, bucket: 'hour', step: HOUR_MS };
    case '7d': return { start: startOfLocalDay(now) - 6 * DAY_MS, end: now, bucket: 'day', step: DAY_MS };
    case '30d': return { start: startOfLocalDay(now) - 29 * DAY_MS, end: now, bucket: 'day', step: DAY_MS };
    default: return { start: null, end: now, bucket: 'day', step: DAY_MS };
  }
}

function bucketStart(t, bucket, base) {
  if (bucket === 'hour') return startOfLocalHour(t);
  const day = startOfLocalDay(t);
  // Selaraskan ke base + n*DAY_MS supaya label hari konsisten.
  if (base === null) return day;
  return base + Math.floor((day - base) / DAY_MS) * DAY_MS;
}

function createUsage(opts = {}) {
  const filePath = opts.filePath
    ? path.resolve(opts.filePath)
    : (process.env.USAGE_PATH ? path.resolve(process.env.USAGE_PATH) : path.join(__dirname, '..', 'usage.jsonl'));
  const maxBytes = Number(opts.maxBytes) || Number(process.env.USAGE_MAX_BYTES) || DEFAULT_MAX_BYTES;
  // Cache hasil parse file aktif by mtime+size; append/rotasi atau edit eksternal
  // mengubah stat sehingga cache otomatis invalid.
  let eventsCache = null; // { key, events }

  function rotateIfNeeded(incomingBytes) {
    try {
      let size = 0;
      try { size = fs.statSync(filePath).size; } catch (e) { size = 0; }
      if (size > 0 && size + incomingBytes > maxBytes) {
        // Satu arsip .1; rotasi berikutnya menimpa arsip lama (bounded).
        fs.renameSync(filePath, filePath + '.1');
      }
    } catch (e) { /* rotasi gagal tidak boleh menghentikan logging */ }
  }

  // record(entry) menambah satu baris JSON. Mengembalikan true kalau tertulis.
  function record(entry) {
    try {
      const item = { time: Date.now(), ...entry };
      const line = JSON.stringify(item) + '\n';
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      rotateIfNeeded(Buffer.byteLength(line));
      fs.appendFileSync(filePath, line);
      eventsCache = null;
      return true;
    } catch (e) {
      return false;
    }
  }

  function readAllEvents() {
    let st;
    try { st = fs.statSync(filePath); } catch (e) { eventsCache = null; return []; }
    const key = st.mtimeMs + ':' + st.size;
    if (eventsCache && eventsCache.key === key) return eventsCache.events;
    let text;
    try { text = fs.readFileSync(filePath, 'utf8'); } catch (e) { return []; }
    const out = [];
    for (const line of text.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      try {
        const ev = JSON.parse(s);
        if (ev && typeof ev === 'object' && Number.isFinite(Number(ev.time))) {
          ev.time = Number(ev.time);
          out.push(ev);
        }
      } catch (e) { /* baris rusak (mis. proses mati di tengah tulis) dilewati */ }
    }
    eventsCache = { key, events: out };
    return out;
  }

  function stats(query = {}) {
    const range = RANGES.includes(query.range) ? query.range : 'today';
    const now = Date.now();
    const win = rangeWindow(range, now);
    const all = readAllEvents();
    const events = all.filter(ev => (win.start === null || ev.time >= win.start) && ev.time <= win.end);
    events.sort((a, b) => a.time - b.time);

    const errors = events.filter(ev => !ev.ok);
    const latencyEvents = events.filter(ev => Number(ev.latencyMs) >= 0 && Number.isFinite(Number(ev.latencyMs)));
    const ttftEvents = events.filter(ev => ev.ttftMs !== null && ev.ttftMs !== undefined && Number.isFinite(Number(ev.ttftMs)) && Number(ev.ttftMs) >= 0);
    const promptTokens = sumField(events, 'prompt_tokens');
    const completionTokens = sumField(events, 'completion_tokens');
    const totalTokens = sumField(events, 'total_tokens');

    // Biaya estimasi (USD) dari peta harga per model — query.pricing dari settings.
    const pricing = query.pricing && typeof query.pricing === 'object' ? query.pricing : {};
    const hasPrice = ev => !!(pricing[ev.model] || pricing[ev.modelId]);

    const totals = {
      requests: events.length,
      ok: events.length - errors.length,
      errors: errors.length,
      error_rate: events.length ? Math.round((errors.length / events.length) * 1000) / 10 : 0,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: totalTokens,
      estimated_cost: round4(events.reduce((s, ev) => s + evCost(ev, pricing), 0)),
      priced_requests: events.filter(hasPrice).length,
      unpriced_requests: events.filter(ev => !hasPrice(ev)).length,
      estimated_requests: events.filter(ev => ev.source === 'estimated').length,
      upstream_requests: events.filter(ev => ev.source === 'upstream').length,
      avg_latency_ms: avgField(latencyEvents, 'latencyMs'),
      avg_ttft_ms: avgField(ttftEvents, 'ttftMs'),
      failovers: sumField(events, 'failovers'),
      cooling: sumField(events, 'cooling'),
      clients: new Set(events.map(ev => ev.client || 'default')).size,
      pools: new Set(events.map(ev => ev.pool).filter(Boolean)).size
    };

    // ----- buckets -----
    const buckets = [];
    if (events.length) {
      const baseStart = win.start !== null ? win.start : startOfLocalDay(events[0].time);
      const start = bucketStart(baseStart, win.bucket, baseStart);
      const end = bucketStart(now, win.bucket, baseStart);
      const byKey = new Map();
      const maxBuckets = 370;
      let cursor = start;
      let guard = 0;
      while (cursor <= end && guard < maxBuckets) {
        const b = { t: cursor, requests: 0, errors: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, latency_ms: 0, estimated_cost: 0 };
        buckets.push(b);
        byKey.set(cursor, b);
        cursor += win.step;
        guard++;
      }
      for (const ev of events) {
        const key = bucketStart(ev.time, win.bucket, baseStart);
        let b = byKey.get(key);
        if (!b) {
          b = { t: key, requests: 0, errors: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, latency_ms: 0, estimated_cost: 0 };
          byKey.set(key, b);
          buckets.push(b);
        }
        b.requests++;
        if (!ev.ok) b.errors++;
        b.prompt_tokens += Number(ev.prompt_tokens) || 0;
        b.completion_tokens += Number(ev.completion_tokens) || 0;
        b.total_tokens += Number(ev.total_tokens) || 0;
        b.latency_ms += Number(ev.latencyMs) || 0;
        b.estimated_cost += evCost(ev, pricing);
      }
      buckets.sort((a, b) => a.t - b.t);
      for (const b of buckets) {
        b.avg_latency_ms = b.requests ? Math.round(b.latency_ms / b.requests) : 0;
        b.estimated_cost = round4(b.estimated_cost);
        delete b.latency_ms;
      }
    }

    // ----- byPool & byClient -----
    function group(keyFn, extra, rows = events) {
      const map = new Map();
      for (const ev of rows) {
        const key = keyFn(ev);
        let g = map.get(key);
        if (!g) {
          g = { requests: 0, errors: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated_requests: 0, failovers: 0, cooling: 0, lat: 0, ttft: 0, ttftN: 0, cost: 0, ...extra(key) };
          map.set(key, g);
        }
        g.requests++;
        if (!ev.ok) g.errors++;
        g.prompt_tokens += Number(ev.prompt_tokens) || 0;
        g.completion_tokens += Number(ev.completion_tokens) || 0;
        g.total_tokens += Number(ev.total_tokens) || 0;
        g.cost += evCost(ev, pricing);
        if (ev.source === 'estimated') g.estimated_requests++;
        g.failovers += Number(ev.failovers) || 0;
        g.cooling += Number(ev.cooling) || 0;
        g.lat += Number(ev.latencyMs) || 0;
        if (ev.ttftMs !== null && ev.ttftMs !== undefined && Number.isFinite(Number(ev.ttftMs))) { g.ttft += Number(ev.ttftMs); g.ttftN++; }
        g.lastTime = Math.max(g.lastTime || 0, Number(ev.time) || 0);
      }
      return Array.from(map.values()).map(g => {
        const out = { ...g };
        out.avg_latency_ms = g.requests ? Math.round(g.lat / g.requests) : 0;
        out.avg_ttft_ms = g.ttftN ? Math.round(g.ttft / g.ttftN) : 0;
        out.error_rate = g.requests ? Math.round((g.errors / g.requests) * 1000) / 10 : 0;
        out.lastUsedAt = g.lastTime || 0;
        out.estimated_cost = round4(g.cost);
        delete out.lat; delete out.ttft; delete out.ttftN; delete out.lastTime; delete out.cost;
        return out;
      }).sort((a, b) => b.total_tokens - a.total_tokens || b.requests - a.requests);
    }

    const poolEvents = events.filter(ev => ev.pool || !ev.provider);
    const byPool = group(ev => ev.pool || '(tanpa pool)', pool => ({ pool }), poolEvents);
    const byClient = group(ev => ev.client || 'default', client => ({ client }), poolEvents);
    // byModel: agregat per pool+model — bahan diagram connection monitoring (pool → model).
    // Kunci "pool::modelId": event baru membawa modelId (id entri model pool, mis. "fast"
    // untuk upstream "gpt-4o-mini"); event lama tanpa modelId jatuh ke "model" (kompat mundur).
    // lastUsedAt menandai model yang "sedang dipakai" di UI.
    const byModel = group(ev => (ev.pool || '(tanpa pool)') + '::' + (ev.modelId || ev.model || '(tanpa model)'), k => {
      const idx = k.indexOf('::');
      return { pool: k.slice(0, idx), model: k.slice(idx + 2) };
    }, poolEvents);

    const providerEvents = events.flatMap(ev => {
      if (!Array.isArray(ev.providerAttempts)) return [{ ...ev, provider: null }];
      return ev.providerAttempts.map(attempt => ({
        ...attempt, time: ev.time, client: ev.client || 'default', pool: ev.pool || ''
      }));
    });
    const byProvider = group(ev => ev.provider || null, provider => ({ provider }), providerEvents);
    const providerRoutes = group(ev => JSON.stringify([ev.provider, ev.client || 'default', ev.pool || '', ev.model || '']), key => {
      const [provider, client, pool, model] = JSON.parse(key);
      return { provider, client, pool, model };
    }, providerEvents);

    // ----- recent (terbaru dulu, termasuk event error/failover) -----
    const recent = events.slice(-RECENT_LIMIT).reverse().map(ev => ({
      time: ev.time,
      pool: ev.pool || '',
      providers: [...new Set((Array.isArray(ev.providerAttempts) ? ev.providerAttempts : []).map(attempt => attempt.provider).filter(Boolean))],
      model: ev.model || '',
      client: ev.client || 'default',
      keyIndex: ev.keyIndex === null || ev.keyIndex === undefined ? null : ev.keyIndex,
      status: ev.status || 0,
      ok: !!ev.ok,
      latencyMs: Number(ev.latencyMs) || 0,
      ttftMs: ev.ttftMs === null || ev.ttftMs === undefined ? null : Number(ev.ttftMs),
      prompt_tokens: Number(ev.prompt_tokens) || 0,
      completion_tokens: Number(ev.completion_tokens) || 0,
      total_tokens: Number(ev.total_tokens) || 0,
      estimated_cost: round4(evCost(ev, pricing)),
      source: ev.source || null,
      stream: !!ev.stream,
      attempts: Number(ev.attempts) || 0,
      failovers: Number(ev.failovers) || 0,
      cooling: Number(ev.cooling) || 0,
      error: ev.error ? String(ev.error).slice(0, 240) : ''
    }));

    return {
      range,
      generatedAt: now,
      file: filePath,
      maxBytes,
      totals,
      buckets,
      byPool,
      byClient,
      byModel,
      byProvider,
      providerRoutes,
      recent
    };
  }

  // Belanja (USD) sejak sinceMs — bahan penegakan budget per pool di gateway.
  // byPool: { namaPool: biaya }; event tanpa pool dikelompokkan "(tanpa pool)".
  function spendSince(sinceMs, pricing = {}) {
    const from = Number(sinceMs) || 0;
    const events = readAllEvents().filter(ev => Number(ev.time) >= from);
    const byPool = {};
    let total = 0;
    for (const ev of events) {
      const c = evCost(ev, pricing);
      total += c;
      const p = ev.pool || '(tanpa pool)';
      byPool[p] = round4((byPool[p] || 0) + c);
    }
    return { since: from, requests: events.length, total: round4(total), byPool };
  }

  return { filePath, maxBytes, record, readAll: readAllEvents, stats, spendSince };
}

module.exports = { createUsage, ceilDiv4, RANGES };
