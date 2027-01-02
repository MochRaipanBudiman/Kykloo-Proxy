// lib/gateway.js — gateway OpenAI-compatible: /v1/models + /v1/chat/completions.
// Rotasi key round-robin per pool, failover 401/403/429 (cooldown) dan 5xx/jaringan, streaming SSE dipipe.
// Auth per-CLI token (settings.matchToken) + metering pemakaian token ke usage.jsonl (upstream atau estimasi).
// Logika rotasi key, failover, budget, dan catatan usage diekstrak ke fungsi bersama
// yang dipakai oleh routeChat dan routeEmbeddings (tidak ada duplikasi).
const express = require('express');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { StringDecoder } = require('string_decoder');
const { ceilDiv4 } = require('./usage');
const { poolModels } = require('./store');

const DEFAULT_COOLDOWN_MS = 60 * 1000;
const DEFAULT_QUOTA_COOLDOWN_MS = 30 * 60 * 1000;
const MAX_RETRY_AFTER_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 120 * 1000;
const DEFAULT_ATTEMPT_TIMEOUT_MS = 30 * 1000;
const MAX_ERROR_TEXT = 500;

// Status upstream yang berarti key/member gagal → pindah key berikutnya seketika.
function shouldFailoverStatus(status) {
  return status === 401 || status === 402 || status === 403 || status === 408 || status === 429 || status >= 500;
}

function normalizeEndpoint(baseURL) {
  return String(baseURL || '').trim().replace(/\/+$/, '');
}

function parseRetryAfter(value) {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
  const at = Date.parse(value);
  if (Number.isFinite(at)) return Math.min(Math.max(at - Date.now(), 1000), MAX_RETRY_AFTER_MS);
  return null;
}

function tokenMatches(expected, provided) {
  if (!expected || !provided) return false;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(provided));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractToken(req) {
  const auth = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (m) return m[1].trim();
  const xKey = req.headers['x-api-key'];
  if (typeof xKey === 'string' && xKey.trim()) return xKey.trim();
  return '';
}

function openaiError(res, status, message, type, code) {
  const error = { message, type: type || 'invalid_request_error' };
  if (code) error.code = code;
  return res.status(status).json({ error });
}

/* ---------------- estimasi & normalisasi token ---------------- */
function numOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function normalizeUsage(raw, estPromptChars, estCompletionChars) {
  const estP = ceilDiv4(estPromptChars);
  const estC = ceilDiv4(estCompletionChars);
  const out = { prompt_tokens: estP, completion_tokens: estC, total_tokens: estP + estC, source: 'estimated' };
  if (raw && typeof raw === 'object') {
    const p = numOrNull(raw.prompt_tokens);
    const c = numOrNull(raw.completion_tokens);
    const t = numOrNull(raw.total_tokens);
    if (p !== null || c !== null || t !== null) {
      out.prompt_tokens = p !== null ? p : (t !== null && c !== null ? Math.max(0, t - c) : estP);
      out.completion_tokens = c !== null ? c : (t !== null && p !== null ? Math.max(0, t - p) : estC);
      out.total_tokens = t !== null ? t : out.prompt_tokens + out.completion_tokens;
      out.source = 'upstream';
    }
  }
  return out;
}

function estimatePromptChars(body) {
  let chars = 0;
  try {
    if (body.messages !== undefined) chars += JSON.stringify(body.messages).length;
    if (body.system !== undefined) chars += JSON.stringify(body.system).length;
    if (body.tools !== undefined) chars += JSON.stringify(body.tools).length;
    if (body.input !== undefined) chars += JSON.stringify(body.input).length;
  } catch (e) { /* body tidak serializable — estimasi 0 */ }
  return chars;
}

function completionText(data) {
  const choices = data && Array.isArray(data.choices) ? data.choices : [];
  let out = '';
  for (const c of choices) {
    const m = c && (c.message || c);
    if (!m) continue;
    if (typeof m.content === 'string') out += m.content;
    else if (m.content != null) { try { out += JSON.stringify(m.content); } catch (e) { /* skip */ } }
    if (typeof m.reasoning_content === 'string') out += m.reasoning_content;
    if (typeof m.reasoning === 'string') out += m.reasoning;
    if (Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        const args = tc && tc.function && tc.function.arguments;
        if (typeof args === 'string') out += args;
        else if (args != null) { try { out += JSON.stringify(args); } catch (e) { /* skip */ } }
      }
    }
  }
  return out;
}

function includeUsageEnabled(options) {
  if (options.streamIncludeUsage !== undefined) return !!options.streamIncludeUsage;
  const v = String(process.env.STREAM_INCLUDE_USAGE === undefined ? '' : process.env.STREAM_INCLUDE_USAGE).trim().toLowerCase();
  return v !== '0' && v !== 'false' && v !== 'no';
}

// Awal periode budget: 'daily' = hari ini 00:00 lokal; 'monthly' = tanggal 1 00:00 lokal.
function periodStartMs(period, now) {
  const d = new Date(now || Date.now());
  if (period === 'daily') { d.setHours(0, 0, 0, 0); return d.getTime(); }
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}

// Resolusi body.model → { pool, model } untuk routing gateway.
// 1) nama pool persis → model default (models[0]);
// 2) "<pool>:<modelId>" → entri model dengan id itu. Nama pool boleh mengandung ':'
//    (konvensi provision <source>:<model>), jadi pencocokan dilakukan terhadap id
//    kandidat penuh "<pool>:<modelId>", bukan split naif pada colon pertama.
// 3) selain itu → null (pemanggil balas 404 model_not_found).
// Deterministik: pool urutan insertion; kandidat pertama yang cocok menang.
function resolveModel(pools, modelName) {
  const name = String(modelName || '').trim();
  if (!name || !pools || typeof pools !== 'object') return null;
  const direct = pools[name];
  if (direct) return { pool: direct, model: poolModels(direct)[0] || null };
  for (const pool of Object.values(pools)) {
    for (const m of poolModels(pool)) {
      if (pool.name + ':' + m.id === name) return { pool, model: m };
    }
  }
  return null;
}

// Model & baseURL efektif untuk satu percobaan key.
// Prioritas model upstream: override per-key (pool "mix": tiap key bisa membawa
// model/baseURL/source sendiri, round-robin = bagi beban antar model) →
// entri model pool multi-model (<pool>:<modelId>) → model pool → nama request.
function memberFor(picked, pool, resolvedModel, poolName) {
  const model = (picked && picked.model)
    || (resolvedModel && (resolvedModel.model || resolvedModel.id))
    || (pool && pool.model)
    || poolName;
  const baseURL = ((picked && picked.baseURL)
    || (resolvedModel && resolvedModel.baseURL)
    || (pool && pool.baseURL)
    || '').trim();
  return { model, baseURL };
}

function createGateway({ store, settings, usage, providerFor, options = {} }) {
  const cooldownMs = Number(options.cooldownMs) || Number(process.env.COOLDOWN_MS) || DEFAULT_COOLDOWN_MS;
  const quotaCooldownMs = Number(options.quotaCooldownMs) || Number(process.env.QUOTA_COOLDOWN_MS) || DEFAULT_QUOTA_COOLDOWN_MS;
  const timeoutMs = Number(options.timeoutMs) || Number(process.env.UPSTREAM_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const attemptTimeoutMs = Number(options.attemptTimeoutMs) || Number(process.env.ATTEMPT_TIMEOUT_MS) || DEFAULT_ATTEMPT_TIMEOUT_MS;
  const streamIncludeUsage = includeUsageEnabled(options);

  // Cooldown key gagal: 402 (kuota habis) lebih lama, 429 hormati Retry-After,
  // status gagal lain (401/403/408/5xx/network/timeout) pakai cooldown default.
  function failoverCooldownMs(status, headers) {
    const retryAfter = headers && typeof headers.get === 'function' ? parseRetryAfter(headers.get('retry-after')) : null;
    if (status === 402) return retryAfter || quotaCooldownMs;
    if (retryAfter) return retryAfter;
    return cooldownMs;
  }

  // Posisi terakhir per pool = index di array keys asli (bukan array hasil filter).
  const cursors = new Map();

  function auth(req, res, next) {
    const provided = extractToken(req);
    const client = settings.matchToken(provided);
    if (!client) {
      res.set('WWW-Authenticate', 'Bearer');
      return openaiError(res, 401, 'token tidak valid atau tidak ada; kirim Authorization: Bearer <token>', 'authentication_error', 'invalid_api_key');
    }
    req.client = client;
    next();
  }

  // Pilih key berikutnya mulai dari cursor+1, lewati key cooling dan yang sudah dicoba di request ini.
  function pickKey(poolName, exclude) {
    const data = store.read();
    const pool = data.pools[poolName];
    if (!pool || !Array.isArray(pool.keys) || !pool.keys.length) return null;
    const keys = pool.keys;
    const now = Date.now();
    const last = cursors.has(poolName) ? cursors.get(poolName) : -1;
    const start = last + 1;
    for (let offset = 0; offset < keys.length; offset++) {
      const idx = ((start + offset) % keys.length + keys.length) % keys.length;
      if (exclude.has(idx)) continue;
      const k = keys[idx];
      if (!k.cooldownUntil || k.cooldownUntil <= now) {
        cursors.set(poolName, idx);
        return { index: idx, value: k.value, model: k.model || '', baseURL: k.baseURL || '', source: k.source || '' };
      }
    }
    return null;
  }

  function markUsed(poolName, index, keyValue) {
    store.mutate(d => {
      const pool = d.pools[poolName];
      if (!pool || !Array.isArray(pool.keys)) return;
      let idx = keyValue ? pool.keys.findIndex(k => k.value === keyValue) : -1;
      if (idx === -1) idx = index; // fallback index lama bila key by-value tidak ketemu (mis. diedit saat in-flight)
      const k = pool.keys[idx];
      if (!k) return;
      k.used = (k.used || 0) + 1;
      k.lastUsedAt = Date.now();
      k.lastError = '';
    });
  }

  function markCooldown(poolName, index, keyValue, ms, errorText) {
    store.mutate(d => {
      const pool = d.pools[poolName];
      if (!pool || !Array.isArray(pool.keys)) return;
      let idx = keyValue ? pool.keys.findIndex(k => k.value === keyValue) : -1;
      if (idx === -1) idx = index;
      const k = pool.keys[idx];
      if (!k) return;
      k.cooldownUntil = Date.now() + ms;
      if (errorText) k.lastError = String(errorText).slice(0, MAX_ERROR_TEXT);
    });
  }

  function markError(poolName, index, keyValue, errorText) {
    store.mutate(d => {
      const pool = d.pools[poolName];
      if (!pool || !Array.isArray(pool.keys)) return;
      let idx = keyValue ? pool.keys.findIndex(k => k.value === keyValue) : -1;
      if (idx === -1) idx = index;
      const k = pool.keys[idx];
      if (!k) return;
      k.lastError = String(errorText || '').slice(0, MAX_ERROR_TEXT);
    });
  }

  // Sisa waktu sampai key paling cepat pulih dari cooldown.
  function earliestRecoveryMs(poolName) {
    const pool = store.read().pools[poolName];
    if (!pool || !pool.keys.length) return 0;
    const now = Date.now();
    const times = pool.keys.map(k => k.cooldownUntil || 0).filter(t => t > now);
    return times.length ? Math.min(...times) - now : 0;
  }

  function hasUsableKey(poolName) {
    const pool = store.read().pools[poolName];
    if (!pool) return false;
    const now = Date.now();
    return pool.keys.some(k => !k.cooldownUntil || k.cooldownUntil <= now);
  }

  // Satu percobaan provider dicatat di dalam event request induk.
  function beginProviderAttempt(list, baseURL, apiKey, model) {
    const started = Date.now();
    let provider = null;
    try { provider = providerFor?.(baseURL, apiKey) || null; } catch (e) { /* config provider tidak menghalangi gateway */ }
    return (status, ok, tokens) => {
      list.push({ provider, model, status, ok, latencyMs: Date.now() - started, ...tokens });
    };
  }

  /* ---------- Split / orkestrasi (pool type 'split') ---------- */
  // Panggil satu endpoint OpenAI-compatible (non-stream) dan normalisasi hasilnya.
  async function callChatJSON({ baseURL, apiKey, body }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(normalizeEndpoint(baseURL) + '/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + (apiKey || ''),
          'Accept': 'application/json'
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      const text = await res.text().catch(() => '');
      let parsed = null;
      try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
      return {
        ok: res.ok,
        status: res.status,
        content: parsed ? completionText(parsed) : (res.ok ? text : ''),
        usage: parsed && parsed.usage && typeof parsed.usage === 'object' ? parsed.usage : null,
        model: parsed && typeof parsed.model === 'string' ? parsed.model : '',
        error: res.ok ? '' : (text.slice(0, 300) || ('HTTP ' + res.status))
      };
    } catch (e) {
      return { ok: false, status: 0, content: '', usage: null, model: '', error: e && e.name === 'AbortError' ? `upstream timeout setelah ${timeoutMs}ms` : ((e && e.message) || 'network error') };
    } finally {
      clearTimeout(timer);
    }
  }

  // Orkestrasi pool split: (planner) -> worker paralel -> merge (concat atau merge-model).
  // Mengembalikan satu hasil agregat untuk satu baris usage.
  async function runSplit(pool, body, modelName, providerAttempts) {
    async function callSplit({ baseURL, apiKey, body: payload }) {
      if (!/^https?:\/\//i.test(baseURL)) return { ok: false, error: 'baseURL member tidak valid' };
      const finish = beginProviderAttempt(providerAttempts, baseURL, apiKey, payload.model);
      const result = await callChatJSON({ baseURL, apiKey, body: payload });
      const tokens = result.ok ? normalizeUsage(result.usage, estimatePromptChars(payload), result.content.length) : null;
      finish(result.status, result.ok, tokens);
      return result;
    }
    const cfg = pool.split || {};
    const strategy = cfg.strategy === 'decompose' ? 'decompose' : 'parallel';
    const members = Array.isArray(pool.keys) ? pool.keys : [];
    const resolveMember = (k) => {
      const modelId = (k && k.model) || pool.model || modelName;
      const modelEntry = poolModels(pool).find(x => x.id === modelId || x.model === modelId);
      return {
        model: modelId,
        baseURL: normalizeEndpoint((k && k.baseURL) || (modelEntry && modelEntry.baseURL) || pool.baseURL || ''),
        apiKey: (k && k.value) || '',
        source: (k && k.source) || pool.source || ''
      };
    };
    const baseBody = { ...body };
    delete baseBody.stream; // panggilan member/worker non-stream; hasil digabung gateway

    // 1) Tentukan tugas
    let tasks; // { label, member, messages }
    if (strategy === 'decompose') {
      const planner = cfg.planner || {};
      const first = members[0];
      const pModel = planner.model || pool.model || modelName;
      const pModelEntry = poolModels(pool).find(x => x.id === pModel || x.model === pModel);
      const pBase = normalizeEndpoint(planner.baseURL || pool.baseURL || (first ? first.baseURL : '') || (pModelEntry && pModelEntry.baseURL) || '');
      const pKey = planner.apiKey || (first ? first.value : '');
      const plan = await callSplit({
        baseURL: pBase,
        apiKey: pKey,
        body: {
          ...baseBody,
          model: pModel,
          messages: [
            { role: 'system', content: 'Pecah tugas pengguna menjadi 2-4 subtask yang saling melengkapi. Balas HANYA dengan JSON array of string, mis. ["subtask 1","subtask 2"].' },
            ...(Array.isArray(body.messages) ? body.messages : [])
          ]
        }
      });
      let sub = null;
      if (plan.ok) {
        const c = (plan.content || '').trim();
        try { const a = JSON.parse(c); if (Array.isArray(a) && a.length) sub = a.map(x => String(x)); } catch (e) { /* bukan JSON */ }
        if (!sub && c) sub = c.split(/\r?\n/).map(s => s.replace(/^\s*[-*\u2022\d.)\s]+/, '').trim()).filter(Boolean);
      }
      if (!sub || !sub.length) sub = ['Kerjakan tugas pengguna secara menyeluruh dan ringkas.'];
      tasks = sub.map((s, i) => ({
        label: 'subtask-' + (i + 1),
        member: resolveMember(members[i % (members.length || 1)]),
        messages: [{ role: 'user', content: s }]
      }));
    } else {
      // parallel: tugas yang sama dikirim ke semua member (ensemble)
      tasks = members.map((k) => ({
        label: k.source || k.model || 'member',
        member: resolveMember(k),
        messages: Array.isArray(body.messages) ? body.messages : [{ role: 'user', content: String(body.prompt || '') }]
      }));
    }

    // 2) Jalankan tugas secara paralel; worker yang gagal di-retry s.d. split.retry kali.
    const retryCount = Number.isFinite(Number(cfg.retry)) ? Math.max(0, Math.min(5, Math.round(Number(cfg.retry)))) : 1;
    const settled = await Promise.all(tasks.map(async (t) => {
      let res = null;
      for (let attempt = 0; attempt <= retryCount; attempt++) {
        res = await callSplit({ baseURL: t.member.baseURL, apiKey: t.member.apiKey, body: { ...baseBody, model: t.member.model, messages: t.messages } });
        if (res.ok) break;
      }
      return {
        label: t.label, member: t.member, messages: t.messages,
        ok: !!(res && res.ok), status: res ? res.status : 0,
        content: res ? res.content : '', usage: res ? res.usage : null,
        model: res ? (res.model || t.member.model) : t.member.model,
        error: res && res.ok ? '' : ((res && res.error) || 'worker gagal')
      };
    }));

    const okResults = settled.filter(r => r.ok);
    const attempts = settled.length;
    const failovers = settled.length - okResults.length;

    if (!okResults.length) {
      const firstErr = settled[0] && settled[0].error ? settled[0].error : 'semua member gagal';
      return { ok: false, status: 502, content: '', model: pool.model || modelName, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, source: null, error: firstErr, attempts, failovers };
    }

    // 3) Merge: merge-model bila dikonfigurasi, kalau tidak concat berlabel
    let mergedContent;
    let mergeModel = okResults[0].model;
    const concat = okResults.map(r => `### ${r.label}\n${r.content}`).join('\n\n');
    const mergeCfg = cfg.merge || {};
    if (mergeCfg.model || mergeCfg.baseURL) {
      const mBase = normalizeEndpoint(mergeCfg.baseURL || pool.baseURL || okResults[0].member.baseURL);
      const mKey = mergeCfg.apiKey || okResults[0].member.apiKey;
      const mModel = mergeCfg.model || pool.model || modelName;
      const merged = await callSplit({
        baseURL: mBase, apiKey: mKey,
        body: { ...baseBody, model: mModel, messages: [
          { role: 'system', content: 'Gabungkan hasil subtask berikut menjadi satu jawaban akhir yang koheren. Balas langsung dengan jawaban akhir.' },
          { role: 'user', content: concat }
        ] }
      });
      if (merged.ok) { mergedContent = merged.content; mergeModel = merged.model || mModel; }
      else { mergedContent = concat; }
    } else {
      mergedContent = concat;
    }

    // 4) Agregasi usage (jumlah member sukses; estimasi bila member tak kirim usage)
    let prompt = 0, completion = 0, total = 0, anyUpstream = false;
    for (const r of okResults) {
      const u = normalizeUsage(r.usage, estimatePromptChars({ messages: r.messages }), (r.content || '').length);
      prompt += u.prompt_tokens; completion += u.completion_tokens; total += u.total_tokens;
      if (u.source === 'upstream') anyUpstream = true;
    }
    if (total === 0) {
      const u = normalizeUsage(null, estimatePromptChars(body), mergedContent.length);
      prompt = u.prompt_tokens; completion = u.completion_tokens; total = u.total_tokens;
    }
    return {
      ok: true, status: 200, content: mergedContent, model: mergeModel || pool.model || modelName,
      prompt_tokens: prompt, completion_tokens: completion, total_tokens: total,
      source: anyUpstream ? 'upstream' : 'estimated',
      error: failovers ? `${failovers} member gagal` : '',
      attempts, failovers
    };
  }

  /* ---------- shared: validasi model + pool ---------- */
  // Mengembalikan { pool } bila valid, atau { error: { status, message, type, code, detail } }
  // agar pemanggil (routeChat / routeEmbeddings) menanggapi lewat fail() dan mencatat usage.
  function resolveAndValidate(modelName, resolved) {
    const pool = resolved && resolved.pool;
    if (!modelName) {
      return { error: { status: 400, message: 'field "model" wajib diisi', type: 'invalid_request_error', code: null, detail: 'model kosong' } };
    }
    if (!pool) {
      return { error: { status: 404, message: 'model pool tidak ditemukan: ' + modelName + ' (pakai nama pool atau "<pool>:<modelId>")', type: 'invalid_request_error', code: 'model_not_found', detail: 'model_not_found' } };
    }
    const poolName = pool.name;
    const hasPoolBase = !!pool.baseURL && /^https?:\/\//i.test(pool.baseURL);
    const hasMemberBase = pool.keys.some(k => !!k.baseURL && /^https?:\/\//i.test(k.baseURL));
    const hasModelBase = poolModels(pool).some(m => !!m.baseURL && /^https?:\/\//i.test(m.baseURL));
    if (!hasPoolBase && !hasMemberBase && !hasModelBase) {
      return { error: { status: 502, message: 'pool "' + poolName + '" belum punya baseURL yang valid', type: 'api_error', code: null, detail: null } };
    }
    if (!pool.keys.length) {
      return { error: { status: 502, message: 'pool "' + poolName + '" belum punya API key', type: 'api_error', code: null, detail: null } };
    }
    return { pool };
  }

  /* ---------- shared: penegakan budget pool ---------- */
  // Mengembalikan null bila boleh lanjut, atau { error } (429 budget_exceeded) bila terlampaui.
  function checkBudget(pool, poolName) {
    if (!pool.budget || !usage || typeof usage.spendSince !== 'function') return null;
    const pricing = settings && typeof settings.pricingMap === 'function' ? settings.pricingMap() : {};
    if (!Object.keys(pricing).length) return null;
    const spend = usage.spendSince(periodStartMs(pool.budget.period), pricing);
    const spent = Number((spend.byPool || {})[poolName]) || 0;
    if (spent >= pool.budget.limit) {
      const per = pool.budget.period === 'daily' ? 'hari' : 'bulan';
      return { error: { status: 429, message: `budget pool "${poolName}" terlampaui: terpakai ${spent} ${pool.budget.currency} dari limit ${pool.budget.limit} per ${per}`, type: 'rate_limit_error', code: 'budget_exceeded', detail: 'budget_exceeded' } };
    }
    return null;
  }

  /* ---------- shared: rotasi key + pemanggilan upstream (non-stream) ---------- */
  // Loop rotasi key: pickKey → fetch upstream → markError/markCooldown/markUsed.
  // Tidak memanggil record secara internal; mengembalikan objek hasil lengkap
  // agar pemanggil (routeChat / routeEmbeddings) bisa catat usage dengan nilai akurat.
  // Mengembalikan { ok, status, model, prompt_tokens, completion_tokens, total_tokens, source,
  //   error, attempts, failovers, keyIndex, cooling, latencyMs, rawBody, rawContentType, retryAfterSecs }
  async function runNonStream({ poolName, pool, body, resolvedModel, endpoint, started, providerAttempts }) {
    const maxAttempts = pool.keys.length;
    const tried = new Set();
    let attempts = 0;
    let failovers = 0;
    let cooling = 0;
    let keyIndex = null;
    let lastErr = null;
    let lastStatus = 0;

    while (attempts < maxAttempts) {
      const picked = pickKey(poolName, tried);
      if (!picked) break;
      tried.add(picked.index);
      attempts++;
      keyIndex = picked.index;

      const member = memberFor(picked, pool, resolvedModel, poolName);
      const memberModel = member.model;
      const memberBase = member.baseURL;
      if (!/^https?:\/\//i.test(memberBase)) {
        lastErr = 'baseURL member tidak valid untuk key #' + picked.index;
        lastStatus = 502;
        markError(poolName, picked.index, picked.value, lastErr);
        failovers++;
        continue;
      }
      const endpointUrl = normalizeEndpoint(memberBase) + endpoint;
      const upstreamBody = JSON.stringify({ ...body, model: memberModel });

      const finishAttempt = beginProviderAttempt(providerAttempts, memberBase, picked.value, memberModel);
      const controller = new AbortController();
      let timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
      let upstream;
      try {
        upstream = await fetch(endpointUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + picked.value,
            'Accept': 'application/json'
          },
          body: upstreamBody,
          signal: controller.signal
        });
      } catch (e) {
        clearTimeout(timer);
        finishAttempt(0, false);
        const msg = e && e.name === 'AbortError' ? `upstream timeout setelah ${attemptTimeoutMs}ms` : (e && e.message) || 'network error';
        lastErr = msg;
        lastStatus = 502;
        markCooldown(poolName, picked.index, picked.value, cooldownMs, msg);
        cooling++;
        failovers++;
        continue;
      }
      clearTimeout(timer);
      // Fase body punya window sendiri: respons tersendat setelah header tidak menggantung tanpa batas.
      timer = setTimeout(() => { try { controller.abort(); } catch (e) { /* sudah di-abort */ } }, timeoutMs);

      if (!upstream.ok) {
        finishAttempt(upstream.status, false);
        const text = await upstream.text().catch(() => '');
        clearTimeout(timer);
        timer = null;
        const detail = text || ('HTTP ' + upstream.status);
        lastErr = detail;
        lastStatus = upstream.status;
        if (shouldFailoverStatus(upstream.status)) {
          const wait = failoverCooldownMs(upstream.status, upstream.headers);
          markCooldown(poolName, picked.index, picked.value, wait, detail);
          cooling++;
          failovers++;
          continue;
        }
        // 4xx lain (400, 404, 422, ...) bukan salah key — teruskan apa adanya ke pemanggil.
        return { ok: false, status: upstream.status, model: memberModel, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, source: null, error: detail, attempts, failovers, keyIndex: picked.index, cooling, rawBody: text, rawContentType: upstream.headers.get('content-type') };
      }

      let text = '';
      try {
        text = await upstream.text();
      } catch (e) {
        clearTimeout(timer);
        const msg = e && e.name === 'AbortError' ? `upstream timeout setelah ${timeoutMs}ms` : ((e && e.message) || 'unknown');
        finishAttempt(upstream.status, false);
        lastErr = 'gagal membaca respons upstream: ' + msg;
        lastStatus = 502;
        markCooldown(poolName, picked.index, picked.value, cooldownMs, lastErr);
        cooling++;
        failovers++;
        continue;
      }
      clearTimeout(timer);
      // Sukses: catat used setelah body lengkap dibaca.
      markUsed(poolName, picked.index, picked.value);
      const latencyMs = Math.max(0, Date.now() - started);
      let parsed = null;
      try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
      const estCompletionChars = (endpoint === '/embeddings') ? 0 : completionText(parsed).length;
      const u = normalizeUsage(parsed && parsed.usage, estimatePromptChars(body), estCompletionChars);
      finishAttempt(upstream.status, true, u);
      return {
        ok: true, status: 200,
        model: (parsed && typeof parsed.model === 'string' && parsed.model) || memberModel,
        prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens, total_tokens: u.total_tokens,
        source: u.source, attempts, failovers, keyIndex: picked.index, cooling, latencyMs,
        rawBody: text, rawContentType: upstream.headers.get('content-type')
      };
    }

    if (!hasUsableKey(poolName)) {
      const waitMs = Math.max(1000, earliestRecoveryMs(poolName));
      const secs = Math.ceil(waitMs / 1000);
      return { ok: false, status: 429, model: pool.model || poolName, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, source: null, error: 'all_keys_cooling', attempts, failovers, keyIndex: null, cooling, retryAfterSecs: secs };
    }
    const message = attempts === 0
      ? `semua key di pool "${poolName}" sedang cooldown`
      : `semua key gagal untuk pool "${poolName}"${lastStatus ? ' (HTTP ' + lastStatus + ')' : ''}: ${String(lastErr || 'unknown error').slice(0, MAX_ERROR_TEXT)}`;
    return { ok: false, status: 502, model: pool.model || poolName, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, source: null, error: message, attempts, failovers, keyIndex: null, cooling };
  }

  /* ---------- routeModels ---------- */
  function routeModels(req, res) {
    const data = store.read();
    const created = Math.floor(Date.now() / 1000);
    const list = [];
    for (const [id, pool] of Object.entries(data.pools)) {
      const models = poolModels(pool);
      const base = {
        object: 'model',
        created,
        owned_by: pool.source || 'kykloo-router',
        type: pool.type || 'single',
        source: pool.source || '',
        keys: pool.keys.length,
        active_keys: pool.keys.filter(k => !k.cooldownUntil || k.cooldownUntil <= Date.now()).length
      };
      // Entri nama pool = model default pool (kompat config CLI lama v0.1).
      list.push({
        id,
        ...base,
        upstream_model: (models[0] && models[0].model) || id,
        model_ids: models.map(m => m.id)
      });
      // Pool multi-model: entri ber-prefix "<pool>:<modelId>" untuk SEMUA model (termasuk
      // models[0] — bentuk yang juga diterima routeChat), discoverability konsisten dengan
      // resolveModel. Pool single-model lama tetap satu entri nama pool (kompat v0.1).
      for (const m of (models.length > 1 ? models : [])) {
        list.push({
          id: id + ':' + m.id,
          ...base,
          pool: id,
          upstream_model: m.model || m.id
        });
      }
    }
    res.json({ object: 'list', data: list });
  }

  /* ---------- routeChat ---------- */
  async function routeChat(req, res) {
    const started = Date.now();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const modelName = typeof body.model === 'string' ? body.model.trim() : '';
    const client = req.client || 'default';
    const isStream = !!body.stream;

    const resolved = modelName ? resolveModel(store.read().pools, modelName) : null;
    const poolName = resolved ? resolved.pool.name : modelName; // status key selalu per nama pool
    const resolvedModel = resolved && resolved.model ? resolved.model : null;

    let attempts = 0;
    let failovers = 0;
    let cooling = 0;
    let keyIndex = null;
    let recorded = false;
    const providerAttempts = [];

    // Satu request = tepat satu baris usage (dijaga flag recorded).
    function record(entry) {
      if (recorded) return;
      recorded = true;
      if (!usage || typeof usage.record !== 'function') return;
      try {
        usage.record({
          time: started,
          client,
          pool: poolName,
          providerAttempts,
          model: entry.model || (resolvedModel ? (resolvedModel.model || resolvedModel.id || modelName) : modelName),
          modelId: resolvedModel ? (resolvedModel.id || resolvedModel.model || modelName) : modelName,
          stream: isStream,
          keyIndex: entry.keyIndex === undefined ? keyIndex : entry.keyIndex,
          attempts: entry.attempts === undefined ? attempts : entry.attempts,
          failovers: entry.failovers === undefined ? failovers : entry.failovers,
          cooling: entry.cooling === undefined ? cooling : entry.cooling,
          status: entry.status || 0,
          ok: !!entry.ok,
          latencyMs: entry.latencyMs === undefined ? Math.max(0, Date.now() - started) : entry.latencyMs,
          ttftMs: entry.ttftMs === undefined ? null : entry.ttftMs,
          prompt_tokens: entry.prompt_tokens || 0,
          completion_tokens: entry.completion_tokens || 0,
          total_tokens: entry.total_tokens || 0,
          source: entry.source || null,
          error: entry.error ? String(entry.error).slice(0, 300) : ''
        });
      } catch (e) { /* logging tidak boleh mengganggu gateway */ }
    }

    function fail(status, message, type, code, detail) {
      record({ status, ok: false, error: detail || message, attempts, failovers, cooling, keyIndex });
      return openaiError(res, status, message, type, code);
    }

    const validated = resolveAndValidate(modelName, resolved);
    if (validated.error) {
      const e = validated.error;
      return fail(e.status, e.message, e.type, e.code, e.detail);
    }
    const pool = validated.pool;
    const budgetErr = checkBudget(pool, poolName);
    if (budgetErr) {
      const e = budgetErr.error;
      return fail(e.status, e.message, e.type, e.code, e.detail);
    }

    // ----- Pool split / orkestrasi (type 'split'): planner -> worker -> merge -----
    if (pool.type === 'split') {
      const r = await runSplit(pool, body, poolName, providerAttempts);
      attempts = r.attempts || 0;
      failovers = r.failovers || 0;
      record({
        status: r.status,
        ok: r.ok,
        keyIndex: null,
        model: r.model,
        attempts, failovers, cooling,
        latencyMs: Math.max(0, Date.now() - started),
        ttftMs: r.ok ? Math.max(0, Date.now() - started) : null,
        prompt_tokens: r.prompt_tokens,
        completion_tokens: r.completion_tokens,
        total_tokens: r.total_tokens,
        source: r.source,
        error: r.error || ''
      });
      if (!r.ok) {
        return openaiError(res, r.status, 'split pool "' + poolName + '" gagal: ' + (r.error || 'unknown'), 'api_error', null);
      }
      const id = 'chatcmpl-split-' + Date.now();
      if (isStream) {
        res.status(200);
        res.set('Content-Type', 'text/event-stream');
        res.set('Cache-Control', 'no-cache, no-transform');
        res.set('X-Accel-Buffering', 'no');
        res.flushHeaders();
        res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', model: r.model, choices: [{ index: 0, delta: { role: 'assistant', content: r.content } }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      res.status(200);
      res.set('Content-Type', 'application/json');
      return res.send(JSON.stringify({
        id,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: r.model,
        choices: [{ index: 0, message: { role: 'assistant', content: r.content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: r.prompt_tokens, completion_tokens: r.completion_tokens, total_tokens: r.total_tokens }
      }));
    }

    const endpoint = '/chat/completions';

    if (isStream) {
      // ----- Streaming SSE: rotasi key + failover sampai stream berhasil dimulai -----
      const maxAttempts = pool.keys.length;
      const tried = new Set();
      let lastErr = null;
      let lastStatus = 0;

      while (attempts < maxAttempts) {
        const picked = pickKey(poolName, tried);
        if (!picked) break;
        tried.add(picked.index);
        attempts++;
        keyIndex = picked.index;

        const member = memberFor(picked, pool, resolvedModel, poolName);
        const memberModel = member.model;
        const memberBase = member.baseURL;
        if (!/^https?:\/\//i.test(memberBase)) {
          lastErr = 'baseURL member tidak valid untuk key #' + picked.index;
          lastStatus = 502;
          markError(poolName, picked.index, picked.value, lastErr);
          failovers++;
          continue;
        }
        const endpointStream = normalizeEndpoint(memberBase) + endpoint;
        const outBody = { ...body, model: memberModel };
        if (streamIncludeUsage) {
          const so = body.stream_options && typeof body.stream_options === 'object' ? body.stream_options : {};
          outBody.stream_options = { ...so, include_usage: true };
        }
        const upstreamBody = JSON.stringify(outBody);

        const finishAttempt = beginProviderAttempt(providerAttempts, memberBase, picked.value, memberModel);
        const controller = new AbortController();
        let timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
        let upstream;
        try {
          upstream = await fetch(endpointStream, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer ' + picked.value,
              'Accept': 'text/event-stream'
            },
            body: upstreamBody,
            signal: controller.signal
          });
        } catch (e) {
          clearTimeout(timer);
          finishAttempt(0, false);
          const msg = e && e.name === 'AbortError' ? `upstream timeout setelah ${attemptTimeoutMs}ms` : (e && e.message) || 'network error';
          lastErr = msg;
          lastStatus = 502;
          markCooldown(poolName, picked.index, picked.value, cooldownMs, msg);
          cooling++;
          failovers++;
          continue;
        }
        clearTimeout(timer);
        // Fase body punya window sendiri: respons tersendat setelah header tidak menggantung tanpa batas.
        timer = setTimeout(() => { try { controller.abort(); } catch (e) { /* sudah di-abort */ } }, timeoutMs);

        if (!upstream.ok) {
          finishAttempt(upstream.status, false);
          const text = await upstream.text().catch(() => '');
          clearTimeout(timer);
          timer = null;
          const detail = text || ('HTTP ' + upstream.status);
          lastErr = detail;
          lastStatus = upstream.status;
          if (shouldFailoverStatus(upstream.status)) {
            const wait = failoverCooldownMs(upstream.status, upstream.headers);
            markCooldown(poolName, picked.index, picked.value, wait, detail);
            cooling++;
            failovers++;
            continue;
          }
          // 4xx lain (400, 404, 422, ...) bukan salah key — teruskan apa adanya ke pemanggil.
          record({ status: upstream.status, ok: false, keyIndex: picked.index, attempts, failovers, cooling, error: String(detail).slice(0, 300) });
          res.status(upstream.status);
          res.set('Content-Type', upstream.headers.get('content-type') || 'application/json');
          return res.send(text);
        }

        // Sukses: catat used sekarang juga supaya klien yang memutus stream di tengah tetap terhitung.
        markUsed(poolName, picked.index, picked.value);
        res.status(200);
        res.set('Content-Type', upstream.headers.get('content-type') || 'application/json');
        res.set('Cache-Control', 'no-cache, no-transform');
        res.set('X-Accel-Buffering', 'no');
        res.flushHeaders();
        if (!upstream.body) {
          finishAttempt(upstream.status, false);
          clearTimeout(timer);
          record({ status: 200, ok: true, keyIndex: picked.index, attempts, failovers, cooling, ttftMs: null, error: 'upstream tidak mengirim body stream' });
          return res.end();
        }

        const decoder = new StringDecoder('utf8');
        let sseBuf = '';
        let streamUsage = null;
        let completionChars = 0;
        let streamModel = '';
        let firstChunkAt = null;
        let firstTokenAt = null;
        let finished = false;
        let streamError = '';
        let sawDone = false;

        function feedText(text) {
          if (!text) return;
          sseBuf += text;
          let nl;
          while ((nl = sseBuf.indexOf('\n')) >= 0) {
            const line = sseBuf.slice(0, nl).replace(/\r$/, '');
            sseBuf = sseBuf.slice(nl + 1);
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (!payload) continue;
            if (payload === '[DONE]') { sawDone = true; continue; }
            let obj;
            try { obj = JSON.parse(payload); } catch (e) { continue; }
            if (!obj || typeof obj !== 'object') continue;
            if (typeof obj.model === 'string' && obj.model) streamModel = obj.model;
            if (obj.error) streamError = 'upstream mengirim error dalam stream';
            if (obj.usage && typeof obj.usage === 'object') streamUsage = obj.usage;
            const choices = Array.isArray(obj.choices) ? obj.choices : [];
            for (const c of choices) {
              const delta = c && (c.delta || c.message);
              if (!delta) continue;
              let gotToken = false;
              if (typeof delta.content === 'string' && delta.content) { completionChars += delta.content.length; gotToken = true; }
              if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) { completionChars += delta.reasoning_content.length; gotToken = true; }
              if (typeof delta.reasoning === 'string' && delta.reasoning) { completionChars += delta.reasoning.length; gotToken = true; }
              if (Array.isArray(delta.tool_calls)) {
                for (const tc of delta.tool_calls) {
                  const args = tc && tc.function && tc.function.arguments;
                  if (typeof args === 'string' && args) { completionChars += args.length; gotToken = true; }
                  else if (args && typeof args === 'object') { try { completionChars += JSON.stringify(args).length; gotToken = true; } catch (e) { /* skip */ } }
                }
              }
              if (gotToken && firstTokenAt === null) firstTokenAt = Math.max(0, Date.now() - started);
            }
          }
        }

        function finishStream(aborted) {
          if (finished) return;
          finished = true;
          try {
            const tail = decoder.end();
            if (tail) feedText(tail);
            if (sseBuf.trim()) feedText('\n');
          } catch (e) { /* abaikan sisa parse */ }
          const u = normalizeUsage(streamUsage, estimatePromptChars(body), completionChars);
          const truncated = !aborted && !sawDone;
          finishAttempt(upstream.status, !aborted && !truncated && !streamError, u);
          record({
            status: 200,
            ok: !aborted && !truncated,
            keyIndex: picked.index,
            model: streamModel || memberModel,
            attempts, failovers, cooling,
            ttftMs: firstTokenAt !== null ? firstTokenAt : firstChunkAt,
            prompt_tokens: u.prompt_tokens,
            completion_tokens: u.completion_tokens,
            total_tokens: u.total_tokens,
            source: u.source,
            error: aborted ? (streamError || 'klien memutus stream sebelum selesai')
              : (truncated ? 'stream selesai tanpa [DONE]' : '')
          });
        }

        const meter = new Transform({
          transform(chunk, enc, cb) {
            try {
              if (firstChunkAt === null) firstChunkAt = Math.max(0, Date.now() - started);
              feedText(decoder.write(chunk));
            } catch (e) { /* meter tidak boleh memutus pipe */ }
            if (timer) {
              clearTimeout(timer);
              timer = setTimeout(() => { try { controller.abort(); } catch (e) { /* sudah di-abort */ } }, timeoutMs);
            }
            cb(null, chunk);
          },
          flush(cb) {
            try { finishStream(false); } catch (e) { /* skip */ }
            cb();
          }
        });
        meter.on('close', () => { try { finishStream(true); } catch (e) { /* skip */ } });

        const nodeStream = Readable.fromWeb(upstream.body);
        const abortUpstream = () => {
          if (timer) clearTimeout(timer);
          try { meter.destroy(); } catch (e) { /* meter sudah tertutup */ }
          nodeStream.destroy();
        };
        res.on('close', abortUpstream);
        nodeStream.on('error', (e) => {
          if (timer) clearTimeout(timer);
          res.removeListener('close', abortUpstream);
          streamError = 'upstream memutus stream: ' + ((e && e.message) || 'unknown');
          try { meter.destroy(); } catch (err) { /* abaikan */ }
          if (!res.writableEnded) res.end();
        });
        nodeStream.on('end', () => {
          if (timer) clearTimeout(timer);
          res.removeListener('close', abortUpstream);
        });
        nodeStream.pipe(meter).pipe(res);
        return;
      }

      if (!hasUsableKey(poolName)) {
        const waitMs = Math.max(1000, earliestRecoveryMs(poolName));
        const secs = Math.ceil(waitMs / 1000);
        res.set('Retry-After', String(secs));
        return fail(429, `semua key di pool "${poolName}" sedang cooldown; coba lagi dalam ${secs}s`, 'rate_limit_error', 'all_keys_cooling', 'all_keys_cooling');
      }
      const message = attempts === 0
        ? `semua key di pool "${poolName}" sedang cooldown`
        : `semua key gagal untuk pool "${poolName}"${lastStatus ? ' (HTTP ' + lastStatus + ')' : ''}: ${String(lastErr || 'unknown error').slice(0, MAX_ERROR_TEXT)}`;
      return fail(502, message, 'api_error', null, String(lastErr || message).slice(0, 300));
    }

    // ----- Non-stream chat -----
    const r = await runNonStream({ poolName, pool, body, resolvedModel, endpoint, started, providerAttempts });
    attempts = r.attempts;
    failovers = r.failovers;
    cooling = r.cooling;
    keyIndex = r.keyIndex;

    if (r.status === 429 && r.error === 'all_keys_cooling') {
      res.set('Retry-After', String(r.retryAfterSecs));
      return fail(429, `semua key di pool "${poolName}" sedang cooldown; coba lagi dalam ${r.retryAfterSecs}s`, 'rate_limit_error', 'all_keys_cooling', 'all_keys_cooling');
    }
    if (!r.ok && r.rawBody !== undefined) {
      // 4xx diteruskan apa adanya (bukan failover key).
      record({ status: r.status, ok: false, keyIndex: r.keyIndex, attempts, failovers, cooling, error: r.error });
      res.status(r.status);
      res.set('Content-Type', r.rawContentType || 'application/json');
      return res.send(r.rawBody);
    }
    if (!r.ok) {
      record({ status: r.status, ok: false, keyIndex: r.keyIndex, attempts, failovers, cooling, error: r.error });
      return fail(r.status, r.error, 'api_error', null, r.error);
    }
    record({ status: 200, ok: true, keyIndex: r.keyIndex, attempts, failovers, cooling, latencyMs: r.latencyMs, ttftMs: r.latencyMs, prompt_tokens: r.prompt_tokens, completion_tokens: r.completion_tokens, total_tokens: r.total_tokens, source: r.source });
    res.status(200);
    res.set('Content-Type', r.rawContentType || 'application/json');
    return res.send(r.rawBody);
  }

  /* ---------- routeEmbeddings ---------- */
  async function routeEmbeddings(req, res) {
    const started = Date.now();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const modelName = typeof body.model === 'string' ? body.model.trim() : '';
    const client = req.client || 'default';

    const resolved = modelName ? resolveModel(store.read().pools, modelName) : null;
    const poolName = resolved ? resolved.pool.name : modelName;
    const resolvedModel = resolved && resolved.model ? resolved.model : null;

    let attempts = 0;
    let failovers = 0;
    let cooling = 0;
    let keyIndex = null;
    let recorded = false;
    const providerAttempts = [];

    function record(entry) {
      if (recorded) return;
      recorded = true;
      if (!usage || typeof usage.record !== 'function') return;
      try {
        usage.record({
          time: started,
          client,
          pool: poolName,
          providerAttempts,
          model: entry.model || (resolvedModel ? (resolvedModel.model || resolvedModel.id || modelName) : modelName),
          modelId: resolvedModel ? (resolvedModel.id || resolvedModel.model || modelName) : modelName,
          stream: false,
          keyIndex: entry.keyIndex === undefined ? keyIndex : entry.keyIndex,
          attempts: entry.attempts === undefined ? attempts : entry.attempts,
          failovers: entry.failovers === undefined ? failovers : entry.failovers,
          cooling: entry.cooling === undefined ? cooling : entry.cooling,
          status: entry.status || 0,
          ok: !!entry.ok,
          latencyMs: entry.latencyMs === undefined ? Math.max(0, Date.now() - started) : entry.latencyMs,
          ttftMs: entry.ttftMs === undefined ? null : entry.ttftMs,
          prompt_tokens: entry.prompt_tokens || 0,
          completion_tokens: entry.completion_tokens || 0,
          total_tokens: entry.total_tokens || 0,
          source: entry.source || null,
          error: entry.error ? String(entry.error).slice(0, 300) : ''
        });
      } catch (e) { /* logging tidak boleh mengganggu gateway */ }
    }

    function fail(status, message, type, code, detail) {
      record({ status, ok: false, error: detail || message, attempts, failovers, cooling, keyIndex });
      return openaiError(res, status, message, type, code);
    }

    const validated = resolveAndValidate(modelName, resolved);
    if (validated.error) {
      const e = validated.error;
      return fail(e.status, e.message, e.type, e.code, e.detail);
    }
    const pool = validated.pool;

    if (body.input === undefined || body.input === null || body.input === '') {
      return fail(400, 'field "input" wajib diisi (string atau array string)', 'invalid_request_error', null, 'input kosong');
    }

    const budgetErr = checkBudget(pool, poolName);
    if (budgetErr) {
      const e = budgetErr.error;
      return fail(e.status, e.message, e.type, e.code, e.detail);
    }

    const endpoint = '/embeddings';

    const r = await runNonStream({ poolName, pool, body, resolvedModel, endpoint, started, providerAttempts });
    attempts = r.attempts;
    failovers = r.failovers;
    cooling = r.cooling;
    keyIndex = r.keyIndex;

    if (r.status === 429 && r.error === 'all_keys_cooling') {
      res.set('Retry-After', String(r.retryAfterSecs));
      return fail(429, `semua key di pool "${poolName}" sedang cooldown; coba lagi dalam ${r.retryAfterSecs}s`, 'rate_limit_error', 'all_keys_cooling', 'all_keys_cooling');
    }
    if (!r.ok && r.rawBody !== undefined) {
      record({ status: r.status, ok: false, keyIndex: r.keyIndex, attempts, failovers, cooling, error: r.error });
      res.status(r.status);
      res.set('Content-Type', r.rawContentType || 'application/json');
      return res.send(r.rawBody);
    }
    if (!r.ok) {
      record({ status: r.status, ok: false, keyIndex: r.keyIndex, attempts, failovers, cooling, error: r.error });
      return fail(r.status, r.error, 'api_error', null, r.error);
    }
    record({ status: 200, ok: true, keyIndex: r.keyIndex, attempts, failovers, cooling, latencyMs: r.latencyMs, ttftMs: r.latencyMs, prompt_tokens: r.prompt_tokens, completion_tokens: r.completion_tokens, total_tokens: r.total_tokens, source: r.source });
    res.status(200);
    res.set('Content-Type', r.rawContentType || 'application/json');
    return res.send(r.rawBody);
  }

  const router = express.Router();
  router.use(auth);
  router.get('/models', routeModels);
  router.post('/chat/completions', routeChat);
  router.post('/embeddings', routeEmbeddings);

  return { router, auth, pickKey, parseRetryAfter, resolveModel };
}

module.exports = { createGateway, parseRetryAfter, normalizeEndpoint, tokenMatches, resolveModel };
