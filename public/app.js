const $ = (id) => document.getElementById(id);
function svgIcon(kind){
  const icons = {
    alert:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>',
    empty:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M8 12l2 2 4-4"/></svg>',
    sparkle:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87L18.18 16l-3.09 6.26L12 13l-3.09 6.26L6 16l-5-4.87L2 9.27l6.91-1.01L12 2z"/></svg>',
    search:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>'
  };
  return icons[kind] || icons.empty;
}
let qcCollapsed = true;
const state = { providers: [], pools: [], poolQuery: '', sources: [], modelSources: null, tab: 'pools', cli: null, revealToken: false, revealTokens: {}, jsonTarget: 'kilo', testResults: {}, clients: null, stats: null, monPools: {}, monRange: 'today', monLoading: false, monSeq: 0, connPool: null, update: null, updateSse: null, updatePollTimer: null, updateFallbackTimer: null, updateRestartTimer: null, updateRestartTries: 0, updateApplying: false, updateDialogErrorShown: false };
let openDrawerEl = null;
let lastTrigger = null;

/* ---------- utils ---------- */
function esc(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function validUrl(v){
  try{ const u = new URL(v); return u.protocol === 'http:' || u.protocol === 'https:'; }
  catch(e){ return false; }
}
function maskKey(k){
  if(!k) return '(kosong)';
  if(k.length <= 14) return k.slice(0, 6) + '…';
  return k.slice(0, 8) + '••••••' + k.slice(-4);
}
function maskToken(t){
  if(!t) return '(kosong)';
  return t.slice(0, 6) + '••••••••••••••••' + t.slice(-4);
}
function relTime(ts){
  if(!ts) return '';
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if(s < 5) return 'baru saja';
  if(s < 60) return s + ' dtk lalu';
  const m = Math.floor(s / 60);
  if(m < 60) return m + ' mnt lalu';
  const h = Math.floor(m / 60);
  if(h < 24) return h + ' jam lalu';
  return Math.floor(h / 24) + ' hari lalu';
}
function truncate(s, n){
  s = String(s == null ? '' : s);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
function fmtInt(n){
  return Math.round(Number(n) || 0).toLocaleString('id-ID');
}
function fmtNum(n){
  n = Number(n) || 0;
  if(n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if(n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if(n >= 1e4) return (n / 1e3).toFixed(1) + 'k';
  return Math.round(n).toLocaleString('id-ID');
}
function fmtMs(ms){
  ms = Number(ms) || 0;
  if(ms >= 1000) return (ms / 1000).toFixed(ms >= 10000 ? 1 : 2) + ' s';
  return Math.round(ms) + ' ms';
}
function fmtClock(ts){
  const d = new Date(ts || Date.now());
  const p = v => String(v).padStart(2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function fmtBucket(t, hourly){
  const d = new Date(t);
  const p = v => String(v).padStart(2, '0');
  if(hourly) return p(d.getHours()) + ':00';
  return p(d.getDate()) + '/' + p(d.getMonth() + 1);
}
function focusEl(id){
  const el = $(id);
  if(el){ el.focus({ preventScroll: false }); }
}
function setError(inputId, errId, msg){
  const input = $(inputId), err = $(errId);
  if(!input || !err) return;
  if(msg){
    err.textContent = msg; err.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', errId);
  }else{
    err.textContent = ''; err.hidden = true;
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }
}
function clearErrors(pairs){
  pairs.forEach(([inputId, errId]) => setError(inputId, errId, ''));
}
function focusFirstInvalid(ids){
  for(const id of ids){ const el = $(id); if(el){ el.focus(); return; } }
}
function toggleInputType(inputId, btnId){
  const inp = $(inputId), btn = $(btnId);
  if(!inp || !btn) return;
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  btn.textContent = show ? 'Tutup' : 'Lihat';
  btn.setAttribute('aria-pressed', String(show));
}

/* ---------- connection indicator + toast ---------- */
function setConn(online){
  // Ada 2 indikator di layout baru: #topbar-conn (chip) dan #sidebar-conn (status card).
  ['conn', 'topbar-conn', 'sidebar-conn'].forEach(id => {
    const el = $(id);
    if(!el) return;
    el.classList.toggle('online', online);
    el.classList.toggle('offline', !online);
    const label = el.querySelector('.conn-label') || el.querySelector('#sidebar-conn-label') || el.querySelector('span:last-child');
    if(label) label.textContent = online ? 'terhubung' : 'terputus';
  });
}
function toast(msg, type){
  const wrap = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + (type === 'error' ? 'error' : 'ok');
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.textContent = msg;
  wrap.appendChild(el);
  while(wrap.children.length > 3) wrap.firstElementChild.remove();
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  }, 3800);
}
async function apiFetch(url, options){
  let res;
  try{
    res = await fetch(url, options);
  }catch(e){
    setConn(false);
    throw new Error('server tidak dapat dihubungi — jalankan: npm start');
  }
  setConn(true);
  // Sesi auth habis → server redirect ke /login (HTML). Arahkan ulang dengan aman.
  if(res.redirected && /\/login(\?|$)/.test(res.url || '')){
    try{ window.location.assign('/login'); }catch(e){}
    throw new Error('Sesi berakhir — silakan login ulang.');
  }
  const ct = res.headers.get('content-type') || '';
  if(!res.ok){
    let msg = 'permintaan gagal (HTTP ' + res.status + ')';
    if(ct.includes('application/json')){
      try{ const d = await res.json(); if(d && d.error) msg = d.error; }catch(e){}
    }else{
      const t = await res.text().catch(() => '');
      if(/\/login|login|password/i.test(t || '')){
        try{ window.location.assign('/login'); }catch(e){}
        throw new Error('Sesi berakhir — silakan login ulang.');
      }
      if(t && t.trim()) msg = t.trim().slice(0, 160);
    }
    throw new Error(msg);
  }
  // Sukses tapi bukan JSON (mis. HTML login) → jangan crash, kembalikan objek kosong.
  if(ct.includes('application/json')){
    try{ return await res.json(); }catch(e){ return {}; }
  }
  return {};
}
async function copyText(text, label){
  if(!text){ toast('Belum ada yang bisa disalin.', 'error'); return; }
  try{
    await navigator.clipboard.writeText(text);
    toast((label || 'Teks') + ' disalin.', 'ok');
  }catch(e){
    try{
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      toast(ok ? (label || 'Teks') + ' disalin.' : 'Gagal menyalin.', ok ? 'ok' : 'error');
    }catch(e2){ toast('Gagal menyalin: ' + e2.message, 'error'); }
  }
}

/* ---------- confirm dialog ---------- */
function confirmDialog({ title, message, confirmLabel }){
  return new Promise((resolve) => {
    const dlg = $('confirm');
    $('confirm-title').textContent = title;
    $('confirm-msg').textContent = message;
    $('confirm-ok').textContent = confirmLabel || 'Hapus';
    const onClose = () => {
      dlg.removeEventListener('close', onClose);
      resolve(dlg.returnValue === 'ok');
    };
    dlg.addEventListener('close', onClose);
    dlg.returnValue = 'cancel';
    dlg.showModal();
  });
}

/* Enter di dialog #confirm = tombol utama (bukan 'Batal' yang pertama di DOM). */
(function(){
  const dlg = $('confirm');
  if(!dlg) return;
  dlg.addEventListener('keydown', (e) => {
    if(e.key !== 'Enter' || e.isComposing) return;
    const ok = $('confirm-ok');
    if(!ok) return;
    e.preventDefault();
    ok.click();
  });
})();

/* ---------- Playground: chat test pools/models ---------- */
const pgHistory = [];
let pgBusy = false;
let pgPoolModel = '';
let pgProviders = [];
const pgProviderModels = new Map();

function pgProviderOptions(){
  const sel = $('pg-provider');
  const keep = sel.value;
  sel.innerHTML = pgProviders.length
    ? pgProviders.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')
    : '<option value="">Belum ada provider</option>';
  if(pgProviders.some(p => p.id === keep)) sel.value = keep;
}

function pgUseProvider(){
  return $('pg-target').value === 'provider';
}

function pgSwitchTarget(){
  const provider = pgUseProvider();
  $('pg-provider-field').hidden = !provider;
  $('pg-stream-field').hidden = provider;
  $('pg-pool-hint').hidden = provider;
  $('pg-model-label').textContent = provider ? 'Model provider' : 'Pool / model';
  pgModelOptions();
}

async function pgFetchProviderModels(){
  const id = $('pg-provider').value;
  if(!id) return;
  const btn = $('pg-provider-load');
  btn.disabled = true;
  $('pg-provider-note').textContent = 'Mengambil daftar model…';
  try{
    const result = await apiFetch('/api/model-sources/models', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ kind:'provider', id })
    });
    pgProviderModels.set(id, result);
  }catch(e){
    pgProviderModels.set(id, { warning:e.message });
  }finally{
    btn.disabled = false;
    if(pgUseProvider() && $('pg-provider').value === id) pgModelOptions();
  }
}

// Opsi select Playground: nama pool (model default) + <pool>:<modelId> untuk model lain.
function pgModelOptions(){
  const sel = $('pg-model');
  if(!sel) return;
  if(pgUseProvider()){
    const provider = pgProviders.find(p => p.id === $('pg-provider').value);
    const result = pgProviderModels.get(provider?.id);
    const models = result?.models || provider?.models || [];
    const keep = sel.value;
    sel.innerHTML = models.length
      ? models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('')
      : '<option value="">Belum ada model</option>';
    if(models.includes(keep)) sel.value = keep;
    $('pg-provider-note').textContent = result?.warning || (result?.from === 'live' ? models.length + ' model dari provider' : '');
    return;
  }
  const keep = pgPoolModel || sel.value;
  const opts = [];
  for(const p of state.pools || []){
    opts.push({ value: p.name, label: p.name + ' (default)' });
    const models = (p.models && p.models.length) ? p.models : [{ id: p.model || p.name }];
    for(const m of models){
      if(m.id && m.id !== p.name && m.id !== (p.model || p.name)) opts.push({ value: p.name + ':' + m.id, label: p.name + ':' + m.id });
    }
  }
  sel.innerHTML = opts.length
    ? opts.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')
    : '<option value="">(belum ada pool — tambah di tab Models &amp; Keys)</option>';
  if(keep && opts.some(o => o.value === keep)) sel.value = keep;
}

async function pgToken(){
  if(!state.cli || !state.cli.tokens){
    try{ state.cli = await apiFetch('/api/cli-info'); }catch(e){ return ''; }
  }
  const t = state.cli && state.cli.tokens;
  return (t && t.default) || (state.cli && state.cli.token) || '';
}

// Estimasi biaya client-side: harga model (state.pricing) × token respons.
function pgCost(modelName, usage){
  const pricing = state.pricing || {};
  const entry = pricing[modelName];
  if(!entry || !usage) return null;
  const p = Number(entry.prompt) || 0;
  const c = Number(entry.completion) || 0;
  return ((Number(usage.prompt_tokens) || 0) * p + (Number(usage.completion_tokens) || 0) * c) / 1e6;
}

async function pgSend(){
  if(pgBusy) return;
  const sel = $('pg-model');
  const model = sel ? sel.value : '';
  const text = $('pg-input').value.trim();
  const provider = pgUseProvider() ? pgProviders.find(p => p.id === $('pg-provider').value) : null;
  if(!model || (pgUseProvider() && !provider)){ toast('Pilih target dan model dulu.', 'error'); return; }
  if(!text){ toast('Prompt masih kosong.', 'error'); $('pg-input').focus(); return; }
  const targetLabel = provider ? provider.name + ' / ' + model : model;
  pgBusy = true;
  const sendBtn = $('pg-send');
  sendBtn.disabled = true; sendBtn.textContent = '⏳ Mengirim…';
  $('pg-status').textContent = 'request…';
  const respEl = $('pg-response');
  const metaEl = $('pg-meta');
  respEl.textContent = '';
  const stream = !provider && $('pg-stream').checked;
  const t0 = Date.now();
  try{
    if(provider){
      const result = await apiFetch('/api/providers/' + encodeURIComponent(provider.id) + '/playground', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ model, prompt:text })
      });
      const cost = pgCost(model, result.usage);
      const message = result.ok ? result.content : 'Gagal (' + result.error.code + ') — ' + result.error.message;
      respEl.textContent = message;
      metaEl.textContent = `${result.latencyMs} ms` + (result.status ? ` · HTTP ${result.status}` : '') +
        (result.usage ? ` · ${result.usage.total_tokens} tokens` : '') + (cost !== null ? ' · ' + fmtMoney(cost) : '');
      pgPushHistory(targetLabel, message, result.usage, result.ok ? 200 : (result.status >= 400 ? result.status : 502), cost);
      return;
    }
    const token = await pgToken();
    if(!token) throw new Error('Token gateway tidak ditemukan');
    const res = await fetch('/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: text }], stream, ...(stream ? { stream_options: { include_usage: true } } : {}) })
    });
    const ct = res.headers.get('content-type') || '';
    if(!res.ok){
      const t = await res.text();
      let msg = t.slice(0, 200);
      try{ const j = JSON.parse(t); msg = (j.error && j.error.message) || msg; }catch(e){ /* teks polos */ }
      respEl.textContent = 'Error ' + res.status + ': ' + msg;
      metaEl.textContent = 'HTTP ' + res.status;
      pgPushHistory(model, '⚠ HTTP ' + res.status, null, res.status, null);
      return;
    }
    if(stream && ct.includes('event-stream')){
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '', full = '', usage = null, modelName = model;
      for(;;){
        const chunk = await reader.read();
        if(chunk.done) break;
        buf += dec.decode(chunk.value, { stream: true });
        let nl;
        while((nl = buf.indexOf('\n')) >= 0){
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if(!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if(!payload || payload === '[DONE]') continue;
          try{
            const obj = JSON.parse(payload);
            if(obj && typeof obj.model === 'string' && obj.model) modelName = obj.model;
            if(obj && obj.usage) usage = obj.usage;
            const d = obj && obj.choices && obj.choices[0] && obj.choices[0].delta && obj.choices[0].delta.content;
            if(d){ full += d; respEl.textContent = full; }
          }catch(e){ /* lewati chunk SSE rusak */ }
        }
      }
      const ms = Date.now() - t0;
      const cost = pgCost(modelName, usage);
      const tok = usage ? (usage.total_tokens || ((Number(usage.prompt_tokens) || 0) + (Number(usage.completion_tokens) || 0))) : null;
      metaEl.textContent = `stream · ${ms} ms` + (tok ? ` · ${tok} tokens` : '') + (cost !== null ? ' · ' + fmtMoney(cost) : '');
      pgPushHistory(model, full, usage, 200, cost);
      return;
    }
    const data = await res.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    respEl.textContent = content || JSON.stringify(data, null, 2);
    const ms = Date.now() - t0;
    const usage = (data && data.usage) || null;
    const modelName = (data && typeof data.model === 'string' && data.model) || model;
    const cost = pgCost(modelName, usage);
    metaEl.textContent = `${ms} ms` + (usage && usage.total_tokens ? ` · ${usage.total_tokens} tokens` : '') + (cost !== null ? ' · ' + fmtMoney(cost) : '');
    pgPushHistory(model, String(content || ''), usage, 200, cost);
  }catch(err){
    respEl.textContent = 'Request gagal: ' + err.message;
    metaEl.textContent = '';
    pgPushHistory(targetLabel, '⚠ ' + err.message, null, 0, null);
  }finally{
    pgBusy = false;
    sendBtn.disabled = false;
    sendBtn.textContent = '▶ Kirim';
    $('pg-status').textContent = '';
  }
}

function pgPushHistory(model, content, usage, status, cost){
  pgHistory.unshift({ time: Date.now(), model, content: String(content || '').slice(0, 140), usage, status, cost });
  if(pgHistory.length > 20) pgHistory.pop();
  renderPgHistory();
}

function renderPgHistory(){
  const el = $('pg-history');
  if(!el) return;
  const metaEl = $('pg-history-meta');
  if(metaEl) metaEl.textContent = pgHistory.length ? pgHistory.length + ' request (sesi ini)' : '';
  if(!pgHistory.length){ el.innerHTML = '<div class="mon-note">Belum ada request di sesi ini.</div>'; return; }
  el.innerHTML = pgHistory.map(h => `<div class="mini-row">
    <div class="mini-main">
      <div class="mini-title">${esc(h.model)} ${h.status && h.status !== 200 ? `<span class="chip err">${h.status}</span>` : ''}</div>
      <div class="mini-sub" style="overflow-wrap:anywhere" title="${esc(h.content)}">${esc(h.content) || '(kosong)'}</div>
    </div>
    <div class="mini-side">${h.cost !== null && h.cost !== undefined ? `<span class="chip" title="Estimasi biaya request">${fmtMoney(h.cost)}</span>` : ''}${h.usage ? `<span class="chip">${h.usage.total_tokens || 0} tok</span>` : ''}</div>
  </div>`).join('');
}

async function initPlayground(){
  renderPgHistory();
  try{
    const [poolsD, pricingD, cliD, providerD] = await Promise.all([
      apiFetch('/api/pools').catch(() => null),
      state.pricing ? Promise.resolve(null) : apiFetch('/api/settings/pricing').catch(() => null),
      (state.cli && state.cli.tokens) ? Promise.resolve(null) : apiFetch('/api/cli-info').catch(() => null),
      apiFetch('/api/providers').catch(() => null)
    ]);
    if(poolsD && poolsD.pools) state.pools = Object.values(poolsD.pools);
    if(pricingD && pricingD.pricing) state.pricing = pricingD.pricing;
    if(cliD && cliD.tokens) state.cli = cliD;
    if(providerD){
      pgProviders = providerD.providers.filter(p => p.id !== 'kykloo-router' && p.baseURL);
      pgProviderOptions();
    }
  }catch(e){ /* data playground bersifat opsional */ }
  pgModelOptions();
}

$('pg-target').addEventListener('change', pgSwitchTarget);
$('pg-model').addEventListener('change', () => { if(!pgUseProvider()) pgPoolModel = $('pg-model').value; });
$('pg-provider').addEventListener('change', pgModelOptions);
$('pg-provider-load').addEventListener('click', pgFetchProviderModels);
$('pg-send').addEventListener('click', pgSend);
$('pg-input').addEventListener('keydown', (e) => {
  if((e.metaKey || e.ctrlKey) && e.key === 'Enter'){ e.preventDefault(); pgSend(); }
});

/* ---------- auth: gate first-run + ubah password ---------- */
// Password belum diset (install pertama) → gate "Buat password dashboard" muncul.
// Sudah diset → tombol "Ubah password" di header; server yang menangani redirect /login.
async function checkAuthGate(){
  try{
    const d = await apiFetch('/api/auth/status');
    state.authConfigured = !!(d && d.configured);
    const gate = $('auth-gate');
    if(gate) gate.hidden = state.authConfigured;
    const btn = $('auth-change-btn');
    if(btn) btn.hidden = !state.authConfigured;
    if(typeof updateSettingsAuthStatus === 'function') updateSettingsAuthStatus();
  }catch(e){ /* server mati — indikator conn yang melaporkan */ }
}

async function authSetupSave(e){
  if(e) e.preventDefault();
  const pw = $('auth-setup-pw').value;
  const pw2 = $('auth-setup-pw2').value;
  const msg = $('auth-setup-msg');
  if(pw.length < 8){ msg.textContent = 'Password minimal 8 karakter.'; return; }
  if(pw !== pw2){ msg.textContent = 'Ulangi password tidak sama.'; return; }
  msg.textContent = '';
  const rememberEl = $('auth-setup-remember');
  const remember = !!(rememberEl && rememberEl.checked);
  try{
    await apiFetch('/api/auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw, remember }) });
    $('auth-gate').hidden = true;
    state.authConfigured = true;
    const btn = $('auth-change-btn');
    if(btn) btn.hidden = false;
    $('auth-setup-pw').value = '';
    $('auth-setup-pw2').value = '';
    toast(remember
      ? 'Password dashboard tersimpan — Remember Me aktif (auto login 30 hari).'
      : 'Password dashboard tersimpan — login berakhir saat browser ditutup.', 'ok');
  }catch(err){ msg.textContent = err.message; }
}

async function authChangeSave(e){
  if(e) e.preventDefault();
  const cur = $('auth-cur-pw').value;
  const nw = $('auth-new-pw').value;
  const nw2 = $('auth-new-pw2').value;
  const msg = $('auth-modal-msg');
  if(nw.length < 8){ msg.textContent = 'Password baru minimal 8 karakter.'; return; }
  if(nw !== nw2){ msg.textContent = 'Ulangi password baru tidak sama.'; return; }
  msg.textContent = '';
  try{
    await apiFetch('/api/auth/password', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword: cur, newPassword: nw }) });
    $('auth-modal').hidden = true;
    $('auth-cur-pw').value = '';
    $('auth-new-pw').value = '';
    $('auth-new-pw2').value = '';
    toast('Password diubah — sesi lain dilogout.', 'ok');
  }catch(err){ msg.textContent = err.message; }
}

$('auth-gate-form').addEventListener('submit', authSetupSave);
$('auth-modal-form').addEventListener('submit', authChangeSave);
function openAuthModal(){
  const msg = $('auth-modal-msg');
  if(msg) msg.textContent = '';
  const modal = $('auth-modal');
  if(modal) modal.hidden = false;
  const cur = $('auth-cur-pw');
  if(cur) cur.focus();
}
// Tombol Ubah password tersedia di topbar, sidebar, dan panel Settings.
['auth-change-btn', 'topbar-auth-btn', 'sidebar-auth-btn', 'settings-auth-change'].forEach(id => {
  const b = $(id);
  if(b) b.addEventListener('click', openAuthModal);
});
$('auth-modal-cancel').addEventListener('click', () => { $('auth-modal').hidden = true; });

/* ---------- navigasi sidebar (dulunya tab top bar) ---------- */
const TAB_TITLES = {
  pools:      ['Models & Keys', 'Provider, pool, dan API key'],
  cli:        ['Pakai di CLI', 'Koneksi Kilo CLI / OpenCode'],
  monitor:    ['Usage / Analytics', 'Token, biaya, latensi, dan routing map'],
  playground: ['Playground', 'Uji coba model langsung'],
  settings:   ['Settings', 'Token gateway, auth, dan sistem']
};
const tabs = Array.from(document.querySelectorAll('.nav-item[data-tab]'));
function activateTab(name, opts){
  opts = opts || {};
  if(name === 'providers') name = 'pools'; // tab lama digabung ke Models & Keys
  if(!['pools', 'cli', 'monitor', 'playground', 'settings'].includes(name)) name = 'pools';
  state.tab = name;
  try{ localStorage.setItem('kykloo-tab', name); }catch(e){}
  tabs.forEach(t => {
    const on = t.dataset.tab === name;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll('[role="tabpanel"]').forEach(p => {
    p.hidden = p.id !== 'panel-' + name;
  });
  // Judul + subjudul topbar minimalis ikut tab aktif.
  const ti = TAB_TITLES[name] || TAB_TITLES.pools;
  const pt = $('page-title'), pm = $('page-meta');
  if(pt) pt.textContent = ti[0];
  if(pm) pm.textContent = ti[1];
  // Mulai dari atas saat pindah tab (scroll panel internal + window).
  if(opts.scrollTop !== false){
    const panel = document.getElementById('panel-' + name);
    if(panel) panel.scrollTop = 0;
    window.scrollTo({ top: 0 });
  }
  if(opts.updateHash !== false && history.replaceState){
    history.replaceState(null, '', '#' + name);
  }
  if(openDrawerEl) closeDrawer(false);
  // Auto refresh data tab tujuan — tidak perlu klik "Muat ulang" manual.
  if(opts.load !== false){
    if(name === 'pools'){
      Promise.resolve(loadProviders()).catch(() => {});
      Promise.resolve(loadPools()).catch(() => {});
      Promise.resolve(loadModelSources()).catch(() => {});
    }
    if(name === 'cli') Promise.resolve(loadCli()).catch(() => {});
    if(name === 'monitor') Promise.resolve(loadMonitoring(false)).catch(() => {});
    if(name === 'playground') initPlayground();
    if(name === 'settings'){
      if(!state.cli) Promise.resolve(loadCliInfo()).catch(() => {}); else renderSettingsToken();
      updateSettingsAuthStatus();
    }
  }
  // Tutup drawer yang masih terbuka saat pindah tab.
}
tabs.forEach(t => {
  t.addEventListener('click', () => {
    activateTab(t.dataset.tab);
  });
  t.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(t);
    let next = null;
    if(e.key === 'ArrowRight' || e.key === 'ArrowDown') next = tabs[(i + 1) % tabs.length];
    else if(e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = tabs[(i - 1 + tabs.length) % tabs.length];
    else if(e.key === 'Home') next = tabs[0];
    else if(e.key === 'End') next = tabs[tabs.length - 1];
    if(next){
      e.preventDefault();
      activateTab(next.dataset.tab);
      next.focus();
    }
  });
});

/* ---------- mobile drawer ---------- */
function openDrawer(id, trigger){
  const d = $(id);
  if(!d) return;
  // Drawer rail kanan: pastikan form ter-expand saat dibuka (mis. dari tombol mobile).
  if(d.dataset.drawer) setDrawerCollapsed(d.dataset.drawer, false);
  lastTrigger = trigger || null;
  openDrawerEl = d;
  d.classList.add('open');
  $('backdrop').classList.add('show');
  document.body.classList.add('no-scroll');
  const first = d.querySelector('input:not([type=hidden]), textarea');
  setTimeout(() => {
    if(openDrawerEl === d && first) first.focus({ preventScroll: true });
  }, 300);
}
function closeDrawer(restoreFocus){
  if(!openDrawerEl) return;
  openDrawerEl.classList.remove('open');
  openDrawerEl = null;
  $('backdrop').classList.remove('show');
  document.body.classList.remove('no-scroll');
  if(restoreFocus !== false && lastTrigger){
    try{ lastTrigger.focus({ preventScroll: true }); }catch(e){}
  }
  lastTrigger = null;
}
$('backdrop').addEventListener('click', () => closeDrawer(true));
document.addEventListener('keydown', (e) => {
  if(e.key === 'Escape' && openDrawerEl) closeDrawer(true);
});

/* ---------- drawer form kanan: minimize / expand ---------- */
// State disimpan di DOM (class collapsed/expanded) — in-memory, reset saat reload.
function setDrawerCollapsed(id, collapsed){
  const d = $('drawer-' + id);
  if(!d) return;
  d.classList.toggle('collapsed', !!collapsed);
  d.classList.toggle('expanded', !collapsed);
  const t = d.querySelector('[data-drawer-toggle]');
  if(t){
    t.setAttribute('aria-expanded', String(!collapsed));
    const ico = t.querySelector('.drawer-toggle-ico');
    if(ico) ico.textContent = collapsed ? '+' : '−';
    const hint = t.querySelector('.drawer-hint');
    if(hint) hint.textContent = collapsed ? 'buka form' : 'minimize';
  }
  const form = d.querySelector('form');
  if(form) form.hidden = !!collapsed;
}
function toggleDrawer(id){
  const d = $('drawer-' + id);
  if(!d) return;
  const willExpand = d.classList.contains('collapsed');
  // Layar sempit: hanya satu panel terbuka agar tidak saling menimpa.
  if(willExpand && window.matchMedia && window.matchMedia('(max-width:1023px)').matches){
    document.querySelectorAll('.drawer').forEach(x => {
      if(x !== d && x.dataset.drawer) setDrawerCollapsed(x.dataset.drawer, true);
    });
  }
  setDrawerCollapsed(id, !willExpand);
}

/* ---------- providers ---------- */
async function loadProviders(focusId){
  try{
    const d = await apiFetch('/api/providers');
    state.providers = d.providers || [];
    renderProviders(focusId);
  }catch(e){
    state.providers = [];
    $('badge-providers').textContent = '0';
    $('list').innerHTML = `
      <div class="empty error">
        <div class="empty-ico" aria-hidden="true">${svgIcon('alert')}</div>
        <p>Gagal memuat provider.</p>
        <span>${esc(e.message)}</span>
      </div>`;
    toast('Gagal memuat provider: ' + e.message, 'error');
  }
}
function renderProviders(focusId){
  const el = $('list');
  el.innerHTML = '';
  $('badge-providers').textContent = String(state.providers.length);
  if(!state.providers.length){
    el.innerHTML = `
      <div class="empty">
        <div class="empty-ico" aria-hidden="true">${svgIcon('empty')}</div>
        <p>Belum ada provider.</p>
        <span>Tambahkan provider pertama lewat formulir "Provider Baru".</span>
      </div>`;
    if(focusId) focusEl(focusId);
    return;
  }
  state.providers.forEach((p, i) => el.appendChild(providerCard(p, i)));
  if(focusId) focusEl(focusId);
}
function providerCard(p, i){
  const art = document.createElement('article');
  art.className = 'card in';
  art.style.setProperty('--i', i);
  art.dataset.id = p.id;
  const pid = esc(p.id);
  const models = (p.models || []).map(m => `<span class="chip">${esc(m)}</span>`).join('') || '<span class="chip">—</span>';
  art.innerHTML = `
    <div class="card-head">
      <div class="card-id">
        <span class="chip accent">${pid}</span>
        <h3 class="card-title" id="prov-h-${pid}" tabindex="-1">${esc(p.name)}</h3>
      </div>
      <span class="chip">${(p.models || []).length} model</span>
    </div>
    <div class="facts">
      <div class="fact"><dt>Base URL</dt><dd class="ellipsis" title="${esc(p.baseURL)}">${esc(p.baseURL || '—')}</dd></div>
      <div class="fact"><dt>API key</dt><dd><div class="key-cell"><span class="key-val"></span><button type="button" class="btn sm ghost" data-act="see" aria-pressed="false">Lihat</button></div></dd></div>
    </div>
    <div class="models">${models}</div>
    <div class="actions">
      <button type="button" class="btn" data-act="edit">Edit</button>
      <button type="button" class="btn danger" data-act="del">Hapus</button>
    </div>
    <form class="edit-form" novalidate hidden autocomplete="off">
      <div class="field">
        <label for="name-${pid}">Nama</label>
        <input id="name-${pid}" data-f="name" type="text" value="${esc(p.name)}">
        <p class="error" id="err-name-${pid}" role="alert" hidden></p>
      </div>
      <div class="field">
        <label for="url-${pid}">Base URL</label>
        <input id="url-${pid}" data-f="url" type="url" value="${esc(p.baseURL)}">
        <p class="error" id="err-url-${pid}" role="alert" hidden></p>
      </div>
      <div class="field">
        <label for="key-${pid}">API key</label>
        <div class="key-wrap">
          <input id="key-${pid}" data-f="key" type="password" value="" placeholder="${p.hasApiKey ? 'Kosongkan untuk mempertahankan key' : 'API key wajib diisi'}" autocomplete="new-password">
          <button type="button" class="btn sm ghost" data-act="see-form" aria-pressed="false">Lihat</button>
        </div>
        <p class="error" id="err-key-${pid}" role="alert" hidden></p>
      </div>
      <div class="actions">
        <button type="submit" class="btn primary">Simpan perubahan</button>
        <button type="button" class="btn" data-act="cancel">Batal</button>
      </div>
    </form>`;

  const keyVal = art.querySelector('.key-val');
  const seeBtn = art.querySelector('[data-act="see"]');
  const editBtn = art.querySelector('[data-act="edit"]');
  const delBtn = art.querySelector('[data-act="del"]');
  const form = art.querySelector('.edit-form');
  const nameInput = art.querySelector('[data-f="name"]');
  const keyInput = art.querySelector('[data-f="key"]');
  let revealed = false;
  let revealedKey = '';

  function paintKey(){
    const masked = p.hasApiKey ? (p.apiKeyMasked || maskKey(p.apiKey || '')) : '(kosong)';
    keyVal.textContent = revealed ? (revealedKey || '(kosong)') : masked;
    seeBtn.textContent = revealed ? 'Tutup' : 'Lihat';
    seeBtn.setAttribute('aria-pressed', String(revealed));
  }
  paintKey();
  seeBtn.addEventListener('click', async () => {
    if(revealed){ revealed = false; paintKey(); return; }
    if(!p.hasApiKey){ revealedKey = ''; revealed = true; paintKey(); return; }
    seeBtn.disabled = true;
    try{
      // Raw key diambil hanya saat diminta eksplisit; tidak pernah ikut di daftar provider.
      const d = await apiFetch('/api/providers/' + encodeURIComponent(p.id) + '/key');
      revealedKey = (d && d.apiKey) || '';
      revealed = true;
      paintKey();
    }catch(err){
      toast('Gagal mengambil API key: ' + err.message, 'error');
    }finally{
      seeBtn.disabled = false;
    }
  });

  editBtn.addEventListener('click', () => {
    form.hidden = !form.hidden;
    art.classList.toggle('editing', !form.hidden);
    editBtn.textContent = form.hidden ? 'Edit' : 'Tutup';
    if(!form.hidden){
      if(nameInput) nameInput.focus();
      art.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });
  form.querySelector('[data-act="cancel"]').addEventListener('click', () => {
    form.hidden = true;
    art.classList.remove('editing');
    editBtn.textContent = 'Edit';
    clearErrors([['name-' + p.id, 'err-name-' + p.id], ['url-' + p.id, 'err-url-' + p.id], ['key-' + p.id, 'err-key-' + p.id]]);
  });
  form.querySelector('[data-act="see-form"]').addEventListener('click', (e) => {
    const show = keyInput.type === 'password';
    keyInput.type = show ? 'text' : 'password';
    e.currentTarget.textContent = show ? 'Tutup' : 'Lihat';
    e.currentTarget.setAttribute('aria-pressed', String(show));
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); saveProvider(p.id); });
  delBtn.addEventListener('click', () => deleteProvider(p));
  return art;
}
async function saveProvider(id){
  const name = $('name-' + id).value.trim();
  const url = $('url-' + id).value.trim();
  const key = $('key-' + id).value.trim();
  const current = state.providers.find(x => x.id === id);
  const keepKey = !!(current && current.hasApiKey);
  const okName = !!name, okUrl = validUrl(url), okKey = !!key || keepKey;
  setError('name-' + id, 'err-name-' + id, okName ? '' : 'Nama wajib diisi.');
  setError('url-' + id, 'err-url-' + id, !url ? 'Base URL wajib diisi.' : (okUrl ? '' : 'Base URL harus diawali http:// atau https://'));
  setError('key-' + id, 'err-key-' + id, okKey ? '' : 'API key wajib diisi.');
  if(!okName || !okUrl || !okKey){
    focusFirstInvalid([!okName && 'name-' + id, !okUrl && 'url-' + id, !okKey && 'key-' + id].filter(Boolean));
    return;
  }
  try{
    const payload = { name, baseURL: url };
    if(key) payload.apiKey = key; // kosong = pertahankan key lama di server
    await apiFetch('/api/providers/' + encodeURIComponent(id), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    toast('Provider "' + name + '" disimpan.', 'ok');
    await loadProviders('prov-h-' + id);
  }catch(err){
    toast('Gagal menyimpan: ' + err.message, 'error');
  }
}
async function addProvider(e){
  e.preventDefault();
  const name = $('prov-name').value.trim();
  const url = $('prov-url').value.trim();
  const model = $('prov-model').value.trim();
  const key = $('prov-key').value.trim();
  const okName = !!name, okUrl = validUrl(url), okModel = !!model, okKey = !!key;
  setError('prov-name', 'err-prov-name', okName ? '' : 'Nama wajib diisi.');
  setError('prov-url', 'err-prov-url', !url ? 'Base URL wajib diisi.' : (okUrl ? '' : 'Base URL harus diawali http:// atau https://'));
  setError('prov-model', 'err-prov-model', okModel ? '' : 'Model ID wajib diisi.');
  setError('prov-key', 'err-prov-key', okKey ? '' : 'API key wajib diisi.');
  if(!okName || !okUrl || !okModel || !okKey){
    focusFirstInvalid([!okName && 'prov-name', !okUrl && 'prov-url', !okModel && 'prov-model', !okKey && 'prov-key'].filter(Boolean));
    return;
  }
  const provBtn = (e && e.submitter) || (e && e.target && e.target.querySelector('button[type="submit"]'));
  if(provBtn) provBtn.disabled = true;
  try{
    const d = await apiFetch('/api/providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, baseURL: url, apiKey: key, model })
    });
    toast('Provider "' + name + '" ditambahkan.', 'ok');
    $('provider-form').reset();
    clearErrors([['prov-name', 'err-prov-name'], ['prov-url', 'err-prov-url'], ['prov-model', 'err-prov-model'], ['prov-key', 'err-prov-key']]);
    $('prov-key').type = 'password';
    $('prov-key-see').textContent = 'Lihat';
    $('prov-key-see').setAttribute('aria-pressed', 'false');
    closeDrawer(false);
    setDrawerCollapsed('provider', true);
    await loadProviders('prov-h-' + (d.id || ''));
  }catch(err){
    toast('Gagal menambah provider: ' + err.message, 'error');
  }finally{
    if(provBtn) provBtn.disabled = false;
  }
}
async function deleteProvider(p){
  const yes = await confirmDialog({
    title: 'Hapus provider?',
    message: 'Provider "' + p.name + '" (' + p.id + ') akan dihapus dari opencode.json. Tindakan ini tidak bisa dibatalkan.',
    confirmLabel: 'Hapus provider'
  });
  if(!yes) return;
  try{
    await apiFetch('/api/providers/' + encodeURIComponent(p.id), { method: 'DELETE' });
    toast('Provider "' + p.name + '" dihapus.', 'ok');
    await loadProviders('providers-heading');
  }catch(err){
    toast('Gagal menghapus: ' + err.message, 'error');
  }
}

/* ---------- ambil model upstream (dipakai form add & edit) ---------- */
async function fetchModelsFor(scope, btn){
  const lines = ($('pool-keys').value || '').split('\n').map(s => s.trim()).filter(Boolean);
  const members = lines.map(parseMemberLine);
  const memberBase = members.map(m => m.baseURL).find(Boolean) || '';
  const poolUrl = (scope === 'add' ? $('pool-url').value : ($('pool-edit-url') ? $('pool-edit-url').value : '')).trim();
  // Pool mix boleh tanpa Base URL pool → pakai baseURL baris member pertama.
  const baseURL = poolUrl || memberBase;
  const keys = members.filter(m => sameProviderBase(m.baseURL || poolUrl, baseURL)).map(m => m.apiKey).filter(Boolean);
  const modelInput = scope === 'add' ? $('pool-model') : $('pool-edit-model');
  const select = scope === 'add' ? $('pool-model-pick') : $('pool-edit-pick');
  const errId = scope === 'add' ? 'err-pool-model' : 'err-pool-edit-model';
  if(!validUrl(baseURL)){
    setError(scope === 'add' ? 'pool-url' : 'pool-edit-url', scope === 'add' ? 'err-pool-url' : 'err-pool-edit-url', 'Isi Base URL yang valid dulu.');
    return;
  }
  clearErrors([[scope === 'add' ? 'pool-url' : 'pool-edit-url', scope === 'add' ? 'err-pool-url' : 'err-pool-edit-url'], [modelInput.id, errId]]);
  const oldText = btn.textContent;
  btn.disabled = true; btn.textContent = 'Memuat…';
  try{
    const d = await apiFetch('/api/fetch-models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseURL, keys })
    });
    const models = d.models || [];
    if(!models.length){
      setError(modelInput.id, errId, 'Provider tidak mengembalikan model apa pun.');
      return;
    }
    select.innerHTML = '<option value="">— pilih model (' + models.length + ') —</option>' + models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    select.hidden = false;
    const cur = modelInput.value.trim();
    if(cur && models.includes(cur)) select.value = cur;
    setError(modelInput.id, errId, '');
    toast(models.length + ' model ditemukan dari provider.', 'ok');
  }catch(err){
    setError(modelInput.id, errId, err.message);
    toast('Gagal mengambil model: ' + err.message, 'error');
  }finally{
    btn.disabled = false; btn.textContent = oldText;
  }
}

/* ---------- pools ---------- */
function poolKey(p, idx){
  return (p && p.name) + '::' + idx;
}
async function loadPools(focusId){
  try{
    const d = await apiFetch('/api/pools');
    state.pools = Object.values((d && d.pools) || {});
    renderPools(focusId);
    pgModelOptions(); // opsi Playground ikut update pool
    // Catatan: loadCli() TIDAK dipanggil di sini — dulu menyebabkan double-fetch
    // saat boot (boot sudah memanggil loadCli). Data CLI dimuat saat tab CLI dibuka.
  }catch(e){
    state.pools = [];
    $('badge-pools').textContent = '0';
    $('pools').innerHTML = `
      <div class="empty error">
        <div class="empty-ico" aria-hidden="true">${svgIcon('alert')}</div>
        <p>Gagal memuat model pool.</p>
        <span>${esc(e.message)}</span>
      </div>`;
    toast('Gagal memuat model pool: ' + e.message, 'error');
  }
}
function renderPools(focusId){
  const el = $('pools');
  if(!el) return;
  el.innerHTML = '';
  const totalActive = state.pools.reduce((acc, p) => acc + (p.keys || []).filter(k => !k.cooldownUntil || k.cooldownUntil <= Date.now()).length, 0);
  $('badge-pools').textContent = state.pools.length + '·' + totalActive;
  $('badge-pools').title = state.pools.length + ' model · ' + totalActive + ' key aktif';
  if(!state.pools.length){
    el.innerHTML = `
      <div class="empty">
        <div class="empty-ico" aria-hidden="true">${svgIcon('sparkle')}</div>
        <p>Belum ada model pool.</p>
        <span>Tambahkan nama model, Base URL provider, dan minimal satu API key. Pool = satu atau lebih model yang dibaca CLI — satu set API key dipakai bersama.</span>
      </div>
      <div class="card" style="margin-top:12px" id="firstrun-card">
        <div class="mon-card-head"><h3>Mulai di sini</h3><span class="meta">3 langkah</span></div>
        <div class="mini-list">
          <div class="mini-row"><div class="mini-main"><div class="mini-title">1. Tambah pool</div><div class="mini-sub">Pakai ⚡ Quick Connect (satu klik) atau form "Model Pool Baru" — nama model, Base URL provider, dan API key.</div></div></div>
          <div class="mini-row"><div class="mini-main"><div class="mini-title">2. Tes di Playground</div><div class="mini-sub">Uji model langsung dari dashboard (tab Playground) sebelum menghubungkan CLI.</div></div></div>
          <div class="mini-row"><div class="mini-main"><div class="mini-title">3. Hubungkan CLI</div><div class="mini-sub">Tab "Pakai di CLI" → deteksi otomatis → tombol Hubungkan ke Kilo CLI / OpenCode.</div></div></div>
        </div>
      </div>`;
    if(focusId) focusEl(focusId);
    return;
  }
  const q = (state.poolQuery || '').trim().toLowerCase();
  const visible = q ? state.pools.filter(p => {
    // Pencarian mencakup field utama, tipe pool, seluruh id model (multi-model),
    // model per-key, dan baseURL tiap model — bukan hanya name/model/source/baseURL.
    const hay = [
      p.name, p.model, p.source, p.baseURL, p.type,
      ...(Array.isArray(p.models) ? p.models.map(m => (m && (m.id || m.model)) || '') : []),
      ...(Array.isArray(p.models) ? p.models.map(m => (m && m.baseURL) || '') : []),
      ...(Array.isArray(p.keys) ? p.keys.map(k => (k && (k.model || k.baseURL)) || '') : [])
    ].join(' ').toLowerCase();
    return hay.includes(q);
  }) : state.pools;
  if(!visible.length){
    el.innerHTML = `
      <div class="empty">
        <div class="empty-ico" aria-hidden="true">${svgIcon('search')}</div>
        <p>Tidak ada pool yang cocok dengan "<span id="pool-q-echo"></span>"</p>
        <span>Coba kata kunci lain, atau kosongkan pencarian untuk melihat semua pool.</span>
        <button type="button" class="btn sm ghost" id="pool-search-clear" style="margin-top:12px">✕ Kosongkan pencarian</button>
      </div>`;
    const echo = $('pool-q-echo'); if(echo) echo.textContent = state.poolQuery.trim();
    const clr = $('pool-search-clear');
    if(clr) clr.addEventListener('click', () => { const si = $('pool-search'); if(si){ si.value = ''; state.poolQuery = ''; renderPools('pools-heading'); si.focus(); } });
    if(focusId) focusEl(focusId);
    return;
  }
  const groups = new Map();
  for(const p of visible){
    const s = (p.source || '').trim() || 'tanpa-sumber';
    if(!groups.has(s)) groups.set(s, []);
    groups.get(s).push(p);
  }
  let i = 0;
  for(const [s, pools] of groups){
    const head = document.createElement('div');
    head.className = 'source-group-head';
    head.style.cssText = 'margin:18px 0 8px;font-weight:700;font-size:15px;display:flex;align-items:center;gap:8px;color:var(--muted)';
    const label = s === 'tanpa-sumber' ? 'Tanpa sumber' : sourceGroupLabel(s);
    head.innerHTML = `<span>${esc(label)}</span><span class="chip">${pools.length}</span>`;
    el.appendChild(head);
    for(const p of pools) el.appendChild(poolCard(p, i++));
  }
  if(focusId) focusEl(focusId);
}
function sourceGroupLabel(s){
  const found = (state.sources || []).find(x => x.id === s);
  return found ? found.label : s;
}
function formatKeyLine(k){
  const model = k.model || '', baseURL = k.baseURL || '', value = k.value || '';
  if(model && baseURL) return `${model} | ${baseURL} | ${value}`;
  if(model) return `${model} | ${value}`;
  return value;
}
// Satu baris member pool: "apiKey" atau "model | apiKey" atau "model | baseURL | apiKey".
function sameProviderBase(left, right){
  return left.replace(/\/+$/, '') === right.replace(/\/+$/, '');
}
function parseMemberLine(line){
  const parts = String(line || '').split('|').map(s => s.trim()).filter(Boolean);
  if(parts.length >= 3) return { model: parts[0], baseURL: parts[1], apiKey: parts[parts.length - 1] };
  if(parts.length === 2) return { model: parts[0], baseURL: '', apiKey: parts[1] };
  return { model: '', baseURL: '', apiKey: parts[0] || '' };
}
function parseMixKey(line, source){
  const m = parseMemberLine(line);
  return { value: m.apiKey, model: m.model, baseURL: m.baseURL, source: source || '' };
}
function parseNode(str){
  const parts = String(str || '').split('|').map(s => s.trim()).filter(Boolean);
  if(parts.length >= 3) return { model: parts[0], baseURL: parts[1], apiKey: parts[2] };
  if(parts.length === 2) return { model: parts[0], baseURL: parts[1], apiKey: '' };
  return { model: parts[0] || '', baseURL: '', apiKey: '' };
}
function formatNode(n){
  n = n || {};
  return [n.model, n.baseURL, n.apiKey].filter(Boolean).join(' | ');
}
function keyStatusChip(k, now){
  if(k.cooldownUntil && k.cooldownUntil > now){
    return `<span class="chip warn key-status" data-cd="${Number(k.cooldownUntil)}">cooldown ${Math.ceil((k.cooldownUntil - now) / 1000)}s</span>`;
  }
  return '<span class="chip accent key-status">aktif</span>';
}
// Hasil test key: utamakan kode error dari body (walau HTTP 200), bukan hanya status HTTP.
function testResultText(r){
  if(!r) return '';
  if(r.ok) return `✓ aktif · ${r.ms} ms · ${(r.models || []).length} model`;
  const code = r.code ? String(r.code) : '';
  const http = r.status ? 'HTTP ' + r.status : 'jaringan';
  const label = code ? (code + (r.status && Number(r.status) !== 200 ? ' · HTTP ' + r.status : '')) : http;
  return `✗ ${label} · ${truncate(r.error || 'gagal', 90)}`;
}
// Chip model untuk kartu pool multi-model — tampil saat pool punya >1 model.
function modelsChips(p){
  const list = (p.models && p.models.length) ? p.models : [{ id: p.model || p.name, model: p.model || p.name }];
  if(list.length < 2) return '';
  return `<div class="model-chips" aria-label="Model dalam pool ${esc(p.name)}">${list.map(m => `<span class="chip" title="upstream: ${esc(m.model || m.id)}">${esc(m.id)}</span>`).join('')}</div>`;
}
// Chip budget kartu pool — tampil saat pool punya budget (limit USD per periode).
function budgetChip(p){
  const b = p && p.budget;
  if(!b || !Number(b.limit)) return '';
  const per = b.period === 'daily' ? '/hari' : '/bln';
  const cur = String(b.currency || 'USD');
  return `<span class="chip accent" title="Budget pool ${esc(cur)} per ${esc(b.period)}">budget ${cur === 'USD' ? '$' : esc(cur + ' ')}${Number(b.limit)}${per}</span>`;
}
// Status expand/minimize per pool — in-memory (reset setiap buka dashboard),
// jadi tetap bertahan saat renderPools ulang karena polling/perubahan data.
const poolExpanded = Object.create(null);

function poolCard(p, i){
  const art = document.createElement('article');
  const expanded = !!poolExpanded[p.name];
  art.className = 'card in pool-card' + (expanded ? ' expanded' : ' collapsed');
  art.style.setProperty('--i', i);
  art.dataset.pool = p.name;
  const keys = p.keys || [];
  const now = Date.now();
  const active = keys.filter(k => !k.cooldownUntil || k.cooldownUntil <= now).length;
  const splitCfg = p.split || {};
  const flowStyle = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:10px 0;font-size:12px;color:var(--muted)';
  const flowHtml = p.type === 'split'
    ? `<div class="orch-flow" style="${flowStyle}"><span class="chip accent">planner</span><span>&rarr;</span><span class="chip">${keys.length} worker</span><span>&rarr;</span><span class="chip">${(splitCfg.merge && splitCfg.merge.model) ? 'merge-model' : 'concat'}</span><span class="muted-note">${splitCfg.strategy === 'decompose' ? 'decompose' : 'parallel'} &middot; retry ${Number.isFinite(Number(splitCfg.retry)) ? Number(splitCfg.retry) : 1}</span></div>`
    : (p.type === 'mix'
      ? `<div class="orch-flow" style="${flowStyle}"><span class="chip accent">round-robin</span><span>&rarr;</span><span class="chip">${keys.length} member</span></div>`
      : '');

  const keyRows = keys.length ? keys.map((k, idx) => {
    const cooling = k.cooldownUntil && k.cooldownUntil > now;
    const res = state.testResults[poolKey(p, idx)];
    const sub = [];
    if(k.lastError) sub.push(`<span class="key-err" title="${esc(k.lastError)}">${esc(truncate(k.lastError, 150))}</span>`);
    if(k.lastErrorCode) sub.push(`<span class="chip err" title="kode error upstream">${esc(k.lastErrorCode)}</span>`);
    if(k.lastUsedAt) sub.push(`<span class="key-time">dipakai ${esc(relTime(k.lastUsedAt))}</span>`);
    if(k.lastTestedAt) sub.push(`<span class="key-time">dites ${esc(relTime(k.lastTestedAt))}</span>`);
    if(res) sub.push(`<span class="key-result ${res.ok ? 'ok' : 'err'}" data-result="${idx}">${esc(res.text)}</span>`);
    else sub.push(`<span class="key-result" data-result="${idx}" hidden></span>`);
    return `<div class="key-item${cooling ? ' cooling' : ''}" data-index="${idx}">
      <div class="key-line">
        <code class="key-code" title="${esc(maskKey(k.value))}">${esc(maskKey(k.value))}</code>
        ${k.model ? `<span class="chip">${esc(k.model)}</span>` : ''}
        ${k.baseURL ? `<span class="chip" title="${esc(k.baseURL)}">${esc(truncate(k.baseURL, 28))}</span>` : ''}
        ${keyStatusChip(k, now)}
        <span class="chip">${Number(k.used || 0)}× pakai</span>
        <span class="key-actions">
          <button type="button" class="btn sm ghost" data-act="test-key" data-index="${idx}">Test</button>
          <button type="button" class="btn sm ghost" data-act="reset-key" data-index="${idx}">Reset</button>
          <button type="button" class="btn sm danger" data-act="del-key" data-index="${idx}">Hapus</button>
        </span>
      </div>
      <div class="key-sub">${sub.join('')}</div>
    </div>`;
  }).join('') : '<div class="key-item"><span class="muted-note">Belum ada API key — tambahkan lewat tombol "+ Tambah key".</span></div>';

  art.innerHTML = `
    <div class="card-head">
      <div class="card-id">
        <span class="chip ${p.type === 'mix' || p.type === 'split' ? 'accent' : ''}">${p.type === 'split' ? 'split' : (p.type === 'mix' ? 'mix' : 'model')}</span>
        ${p.source ? `<span class="chip">${esc(p.source)}</span>` : ''}
        <h3 class="card-title mono" id="pool-h-${i}" tabindex="-1">${esc(p.name)}</h3>
      </div>
      <span class="chip ${active === keys.length && keys.length ? '' : 'warn'}">${active}/${keys.length} key aktif</span>
      <button type="button" class="pool-toggle" data-act="toggle" aria-expanded="${expanded}" aria-controls="pool-detail-${i}" aria-label="${expanded ? 'Sembunyikan detail pool' : 'Tampilkan detail pool'}" title="${expanded ? 'Sembunyikan detail' : 'Tampilkan detail'}"><span class="pool-toggle-ico" aria-hidden="true">${expanded ? '▾' : '▸'}</span><span class="pool-toggle-label">${expanded ? 'Sembunyikan' : 'Detail'}</span></button>
    </div>
    <div class="pool-detail" id="pool-detail-${i}">
    <div class="facts">
      <div class="fact"><dt>Sumber</dt><dd>${esc(p.source || '—')}</dd></div>
      <div class="fact"><dt>Base URL</dt><dd class="ellipsis" title="${esc(p.baseURL)}">${esc(p.baseURL || (p.type === 'mix' ? 'per member' : '—'))}</dd></div>
      <div class="fact"><dt>Upstream</dt><dd class="ellipsis" title="${esc(p.model || p.name)}">${esc(p.model || p.name || '—')}</dd></div>
    </div>
    ${modelsChips(p)}${budgetChip(p) ? `<div class="model-chips">${budgetChip(p)}</div>` : ''}
    ${flowHtml}
    <div class="keys">${keyRows}</div>
    </div>
    <form class="add-key-form" novalidate hidden autocomplete="off">
      <div class="key-wrap">
        <input type="password" data-f="new-key" placeholder="API key baru…" autocomplete="off" aria-label="API key baru untuk ${esc(p.name)}">
        <button type="button" class="btn sm ghost" data-act="see-new">Lihat</button>
      </div>
      <div class="actions">
        <button type="submit" class="btn sm primary">+ Tambah key</button>
        <button type="button" class="btn sm" data-act="cancel-add">Batal</button>
      </div>
    </form>
    <div class="actions">
      <button type="button" class="btn" data-act="add-key">+ Tambah key</button>
      <button type="button" class="btn" data-act="test-all">Test semua</button>
      <button type="button" class="btn" data-act="edit">Edit</button>
      <button type="button" class="btn danger" data-act="del">Hapus</button>
    </div>
    <form class="edit-form" novalidate hidden autocomplete="off">
      <div class="field">
        <label for="pool-edit-url-${i}">Base URL</label>
        <input id="pool-edit-url-${i}" data-f="edit-url" type="url" value="${esc(p.baseURL)}">
        <p class="error" id="err-pool-edit-url-${i}" role="alert" hidden></p>
      </div>
      <div class="field">
        <label for="pool-edit-source-${i}">Sumber / App</label>
        <input id="pool-edit-source-${i}" data-f="edit-source" type="text" value="${esc(p.source || '')}" placeholder="mis. freebuff, kilo, gemini">
      </div>
      <div class="field">
        <label for="pool-edit-type-${i}">Tipe pool</label>
        <select id="pool-edit-type-${i}" data-f="edit-type">
          <option value="single"${p.type === 'single' || !p.type ? ' selected' : ''}>Single — satu model, key dirotasi</option>
          <option value="mix"${p.type === 'mix' ? ' selected' : ''}>Mix / Collab — beberapa model, bagi beban</option>
          <option value="split"${p.type === 'split' ? ' selected' : ''}>Split / Orchestrator — planner → worker → merge</option>
        </select>
      </div>
      <div class="split-cfg" data-split-cfg${p.type === 'split' ? '' : ' hidden'} style="border-top:1px dashed var(--line);margin-top:10px;padding-top:10px">
        <div class="field">
          <label for="pool-edit-split-strategy-${i}">Strategi split</label>
          <select id="pool-edit-split-strategy-${i}" data-f="edit-split-strategy">
            <option value="parallel"${(p.split && p.split.strategy) === 'parallel' ? ' selected' : ''}>Parallel — tugas sama ke semua worker</option>
            <option value="decompose"${(p.split && p.split.strategy) === 'decompose' ? ' selected' : ''}>Decompose — planner pecah jadi subtask</option>
          </select>
        </div>
        <div class="field">
          <label for="pool-edit-split-retry-${i}">Retry per worker <span class="hint">0–5</span></label>
          <input id="pool-edit-split-retry-${i}" data-f="edit-split-retry" type="number" min="0" max="5" value="${(p.split && Number.isFinite(Number(p.split.retry))) ? Number(p.split.retry) : 1}">
        </div>
        <div class="field">
          <label for="pool-edit-split-planner-${i}">Planner <span class="hint">model | baseURL | apiKey</span></label>
          <input id="pool-edit-split-planner-${i}" data-f="edit-split-planner" type="text" value="${esc(formatNode(p.split && p.split.planner))}" placeholder="mis. gpt-4o | https://api.openai.com/v1 | sk-...">
        </div>
        <div class="field">
          <label for="pool-edit-split-merge-${i}">Merge <span class="hint">opsional · model | baseURL | apiKey</span></label>
          <input id="pool-edit-split-merge-${i}" data-f="edit-split-merge" type="text" value="${esc(formatNode(p.split && p.split.merge))}" placeholder="kosong = gabung concat">
        </div>
      </div>
      <div class="field">
        <label for="pool-edit-model-${i}">Model upstream <span class="hint">default = nama model</span></label>
        <div class="model-row">
          <input id="pool-edit-model-${i}" data-f="edit-model" type="text" value="${esc(p.model || p.name)}" autocomplete="off">
          <button type="button" class="btn sm" data-act="fetch-edit">Ambil model</button>
        </div>
        <select class="model-select" id="pool-edit-pick-${i}" data-f="edit-pick" aria-label="Pilih model upstream" hidden></select>
        <p class="error" id="err-pool-edit-model-${i}" role="alert" hidden></p>
      </div>
      <div class="field">
        <label for="pool-edit-models-${i}">Models <span class="hint">satu per baris · <code>model-id</code> atau <code>model-id | baseURL</code> · kosong = satu model default</span></label>
        <textarea id="pool-edit-models-${i}" data-f="edit-models" rows="4" spellcheck="false" placeholder="mis. gpt-4o&#10;claude-3-5-sonnet | https://api.anthropic.com/v1"></textarea>
        <p class="error" id="err-pool-edit-models-${i}" role="alert" hidden></p>
        <p class="hint" style="margin-top:6px">Baris pertama = model default (juga dibaca dari nama pool). Semua model berbagi API key pool; model tambahan terlihat di CLI sebagai <code>&lt;pool&gt;:&lt;model&gt;</code>.</p>
      </div>
      <div class="field">
        <label for="pool-edit-budget-limit-${i}">Budget <span class="hint">opsional · USD per periode · kosong = tanpa budget</span></label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input id="pool-edit-budget-limit-${i}" data-f="edit-budget-limit" type="number" min="0" step="0.01" value="${(p.budget && Number.isFinite(Number(p.budget.limit))) ? Number(p.budget.limit) : ''}" placeholder="kosong = tanpa budget" autocomplete="off">
          <select id="pool-edit-budget-period-${i}" data-f="edit-budget-period" aria-label="Periode budget">
            <option value="monthly"${(p.budget && p.budget.period) === 'daily' ? '' : ' selected'}>per bulan</option>
            <option value="daily"${(p.budget && p.budget.period) === 'daily' ? ' selected' : ''}>per hari</option>
          </select>
        </div>
        <p class="error" id="err-pool-edit-budget-${i}" role="alert" hidden></p>
      </div>
      <div class="field">
        <label for="pool-keys-${i}">API keys <span class="hint">satu per baris · status key lama dipertahankan</span></label>
        <textarea id="pool-keys-${i}" data-f="edit-keys" rows="6" spellcheck="false"></textarea>
        <p class="error" id="err-pool-keys-${i}" role="alert" hidden></p>
      </div>
      <div class="actions">
        <button type="submit" class="btn primary">Simpan perubahan</button>
        <button type="button" class="btn" data-act="cancel">Batal</button>
      </div>
    </form>`;

  const $c = (sel) => art.querySelector(sel);
  const editBtn = $c('[data-act="edit"]');
  const editForm = $c('.edit-form');
  const addForm = $c('.add-key-form');
  const addBtn = $c('[data-act="add-key"]');
  const ta = $c('[data-f="edit-keys"]');
  const newKeyInput = $c('[data-f="new-key"]');

  // Toggle minimize ↔ fullsize: klik header kartu atau tombol expand.
  const applyExpanded = (exp) => {
    poolExpanded[p.name] = exp;
    art.classList.toggle('collapsed', !exp);
    art.classList.toggle('expanded', exp);
    const tg = $c('[data-act="toggle"]');
    if(tg){
      tg.setAttribute('aria-expanded', String(exp));
      tg.setAttribute('aria-label', exp ? 'Sembunyikan detail pool' : 'Tampilkan detail pool');
      tg.title = exp ? 'Sembunyikan detail' : 'Tampilkan detail';
      const ico = tg.querySelector('.pool-toggle-ico');
      if(ico) ico.textContent = exp ? '▾' : '▸';
      const lbl = tg.querySelector('.pool-toggle-label');
      if(lbl) lbl.textContent = exp ? 'Sembunyikan' : 'Detail';
    }
  };
  const head = $c('.card-head');
  if(head) head.addEventListener('click', () => applyExpanded(art.classList.contains('collapsed')));

  $c('[data-act="add-key"]').addEventListener('click', () => {
    addForm.hidden = !addForm.hidden;
    if(editForm.hidden === false){ editForm.hidden = true; editBtn.textContent = 'Edit'; art.classList.remove('editing'); }
    if(!addForm.hidden) newKeyInput.focus();
  });
  $c('[data-act="cancel-add"]').addEventListener('click', () => {
    addForm.hidden = true; addForm.reset(); newKeyInput.type = 'password';
    const see = $c('[data-act="see-new"]'); see.textContent = 'Lihat'; see.setAttribute('aria-pressed', 'false');
  });
  $c('[data-act="see-new"]').addEventListener('click', (e) => {
    const show = newKeyInput.type === 'password';
    newKeyInput.type = show ? 'text' : 'password';
    e.currentTarget.textContent = show ? 'Tutup' : 'Lihat';
    e.currentTarget.setAttribute('aria-pressed', String(show));
  });
  addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = newKeyInput.value.trim();
    if(!val){ toast('API key wajib diisi.', 'error'); newKeyInput.focus(); return; }
    const submit = addForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    try{
      await apiFetch('/api/pools/' + encodeURIComponent(p.name) + '/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: val })
      });
      toast('API key ditambahkan ke "' + p.name + '".', 'ok');
      await loadPools();
    }catch(err){
      toast('Gagal menambah key: ' + err.message, 'error');
      submit.disabled = false;
    }
  });

  editBtn.addEventListener('click', () => {
    editForm.hidden = !editForm.hidden;
    if(addForm.hidden === false) addForm.hidden = true;
    art.classList.toggle('editing', !editForm.hidden);
    editBtn.textContent = editForm.hidden ? 'Edit' : 'Tutup';
    if(!editForm.hidden){
      ta.value = keys.map(formatKeyLine).join('\n');
      const modelsTa = $c('[data-f="edit-models"]');
      if(modelsTa){
        const list = (p.models && p.models.length) ? p.models : [{ id: p.model || p.name, baseURL: '' }];
        modelsTa.value = list.map(m => [m.id, m.baseURL].filter(Boolean).join(' | ')).join('\n');
      }
      ta.focus();
      art.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });
  $c('[data-act="cancel"]').addEventListener('click', () => {
    editForm.hidden = true;
    art.classList.remove('editing');
    editBtn.textContent = 'Edit';
    setError('pool-edit-url-' + i, 'err-pool-edit-url-' + i, '');
    setError('pool-edit-model-' + i, 'err-pool-edit-model-' + i, '');
    setError('pool-keys-' + i, 'err-pool-keys-' + i, '');
  });
  $c('[data-act="fetch-edit"]').addEventListener('click', (e) => {
    fetchModelsFromEdit(p, i, e.currentTarget);
  });
  const editPick = $c('[data-f="edit-pick"]');
  editPick.addEventListener('change', () => {
    if(editPick.value) $c('[data-f="edit-model"]').value = editPick.value;
  });
  const editTypeSel = $c('[data-f="edit-type"]');
  const splitCfgEl = $c('[data-split-cfg]');
  if(editTypeSel && splitCfgEl){
    const applySplit = () => { splitCfgEl.hidden = editTypeSel.value !== 'split'; };
    editTypeSel.addEventListener('change', applySplit);
    applySplit();
  }
  editForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    await savePoolEdit(p, i);
  });

  $c('[data-act="test-all"]').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = 'Menguji…';
    try{
      const d = await apiFetch('/api/pools/' + encodeURIComponent(p.name) + '/test', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      (d.results || []).forEach(r => {
        state.testResults[poolKey(p, r.index)] = {
          ok: r.ok,
          code: r.code || '',
          text: testResultText(r)
        };
      });
      if(d.pool) state.pools = state.pools.map(x => x.name === p.name ? d.pool : x);
      renderPools();
      const okN = (d.results || []).filter(r => r.ok).length;
      toast(`Test "${p.name}": ${okN}/${(d.results || []).length} key aktif.`, okN ? 'ok' : 'error');
    }catch(err){
      btn.disabled = false; btn.textContent = 'Test semua';
      toast('Test gagal: ' + err.message, 'error');
    }
  });

  art.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if(!btn) return;
    const idx = Number(btn.dataset.index);
    const act = btn.dataset.act;
    if(act === 'test-key'){
      btn.disabled = true; btn.textContent = '…';
      try{
        const d = await apiFetch('/api/pools/' + encodeURIComponent(p.name) + '/test', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ index: idx })
        });
        const r = (d.results || [])[0];
        if(r){
          state.testResults[poolKey(p, idx)] = {
            ok: r.ok,
            code: r.code || '',
            text: testResultText(r)
          };
        }
        if(d.pool) state.pools = state.pools.map(x => x.name === p.name ? d.pool : x);
        renderPools();
        if(r) toast(r.ok ? `Key #${idx + 1} aktif (${r.ms} ms).` : `Key #${idx + 1} gagal${r.code ? ' [' + r.code + ']' : ''}: ${truncate(r.error || r.status, 80)}`, r.ok ? 'ok' : 'error');
      }catch(err){
        btn.disabled = false; btn.textContent = 'Test';
        toast('Test gagal: ' + err.message, 'error');
      }
    }else if(act === 'reset-key'){
      try{
        await apiFetch('/api/pools/' + encodeURIComponent(p.name) + '/keys/' + idx + '/reset', { method: 'POST' });
        delete state.testResults[poolKey(p, idx)];
        toast('Status key #' + (idx + 1) + ' direset.', 'ok');
        await loadPools();
      }catch(err){ toast('Gagal reset key: ' + err.message, 'error'); }
    }else if(act === 'del-key'){
      const k = keys[idx];
      if(!k) return;
      const yes = await confirmDialog({
        title: 'Hapus API key?',
        message: 'Key ' + maskKey(k.value) + ' akan dihapus dari pool "' + p.name + '".',
        confirmLabel: 'Hapus key'
      });
      if(!yes) return;
      try{
        await apiFetch('/api/pools/' + encodeURIComponent(p.name) + '/keys/' + idx, { method: 'DELETE' });
        delete state.testResults[poolKey(p, idx)];
        toast('API key dihapus dari "' + p.name + '".', 'ok');
        await loadPools();
      }catch(err){ toast('Gagal menghapus key: ' + err.message, 'error'); }
    }else if(act === 'del'){
      deletePool(p);
    }
  });

  return art;
}
async function fetchModelsFromEdit(p, i, btn){
  const lines = ($('pool-keys-' + i).value || '').split('\n').map(s => s.trim()).filter(Boolean);
  const members = lines.map(parseMemberLine);
  const memberBase = members.map(m => m.baseURL).find(Boolean) || '';
  // Pool mix/split boleh tanpa Base URL pool → pakai baseURL baris member pertama.
  const poolUrl = $('pool-edit-url-' + i).value.trim();
  const baseURL = poolUrl || memberBase;
  const keys = members.filter(m => sameProviderBase(m.baseURL || poolUrl, baseURL)).map(m => m.apiKey).filter(Boolean);
  const modelInput = $('pool-edit-model-' + i);
  const pick = $('pool-edit-pick-' + i);
  if(!validUrl(baseURL)){
    setError('pool-edit-url-' + i, 'err-pool-edit-url-' + i, 'Base URL harus diawali http:// atau https://');
    return;
  }
  clearErrors([['pool-edit-url-' + i, 'err-pool-edit-url-' + i], ['pool-edit-model-' + i, 'err-pool-edit-model-' + i]]);
  const oldText = btn.textContent;
  btn.disabled = true; btn.textContent = 'Memuat…';
  try{
    const d = await apiFetch('/api/fetch-models', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseURL, keys })
    });
    const models = d.models || [];
    if(!models.length){
      setError('pool-edit-model-' + i, 'err-pool-edit-model-' + i, 'Provider tidak mengembalikan model apa pun.');
      return;
    }
    pick.innerHTML = '<option value="">— pilih model (' + models.length + ') —</option>' + models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    pick.hidden = false;
    const cur = modelInput.value.trim();
    if(cur && models.includes(cur)) pick.value = cur;
    toast(models.length + ' model ditemukan dari provider.', 'ok');
  }catch(err){
    setError('pool-edit-model-' + i, 'err-pool-edit-model-' + i, err.message);
    toast('Gagal mengambil model: ' + err.message, 'error');
  }finally{
    btn.disabled = false; btn.textContent = oldText;
  }
}
async function savePoolEdit(p, i){
  const url = $('pool-edit-url-' + i).value.trim();
  const model = $('pool-edit-model-' + i).value.trim() || p.name;
  const source = $('pool-edit-source-' + i).value.trim();
  const type = ['mix', 'split'].includes($('pool-edit-type-' + i).value) ? $('pool-edit-type-' + i).value : 'single';
  const lines = $('pool-keys-' + i).value.split('\n').map(s => s.trim()).filter(Boolean);
  // Mix & split: satu baris = member/worker (model | baseURL | apiKey). Single: key polos.
  const keys = (type === 'mix' || type === 'split') ? lines.map(l => parseMixKey(l, source)) : lines;
  const split = type === 'split' ? {
    strategy: $('pool-edit-split-strategy-' + i).value === 'decompose' ? 'decompose' : 'parallel',
    retry: Number($('pool-edit-split-retry-' + i).value),
    planner: parseNode($('pool-edit-split-planner-' + i).value),
    merge: parseNode($('pool-edit-split-merge-' + i).value)
  } : null;
  // Models multi-model: satu per baris "model-id" atau "model-id | baseURL".
  const modelsLines = $('pool-edit-models-' + i).value.split('\n').map(s => s.trim()).filter(Boolean);
  const models = modelsLines.map(l => {
    const parts = l.split('|').map(s => s.trim()).filter(Boolean);
    return { id: parts[0] || '', model: parts[0] || '', baseURL: parts[1] || '' };
  });
  const okUrl = validUrl(url), okKeys = keys.length > 0;
  const okModels = models.length === 0 || (models.every(m => m.id) && new Set(models.map(m => m.id)).size === models.length);
  // Budget (opsional): kosong = tanpa budget (null → hapus budget yang ada).
  const budgetLimitRaw = $('pool-edit-budget-limit-' + i).value.trim();
  let budget = null, okBudget = true;
  if(budgetLimitRaw){
    const n = Number(budgetLimitRaw);
    if(!Number.isFinite(n) || n <= 0) okBudget = false;
    else budget = { limit: n, period: $('pool-edit-budget-period-' + i).value === 'daily' ? 'daily' : 'monthly' };
  }
  // Base URL pool wajib untuk tipe single (key polos tanpa baseURL sendiri);
  // pool mix/split boleh mengandalkan baseURL per baris key/model.
  const needUrl = type === 'single';
  const hasMemberBase = keys.some(k => k && typeof k === 'object' && validUrl(k.baseURL)) || models.some(m => validUrl(m.baseURL));
  const okBase = needUrl ? okUrl : (!url ? hasMemberBase : okUrl);
  setError('pool-edit-url-' + i, 'err-pool-edit-url-' + i, needUrl
    ? (!url ? 'Base URL wajib diisi.' : (okUrl ? '' : 'Base URL harus diawali http:// atau https://'))
    : (!okBase ? (url ? 'Base URL harus diawali http:// atau https://' : 'Isi Base URL pool atau baseURL di baris key/model.') : ''));
  setError('pool-keys-' + i, 'err-pool-keys-' + i, okKeys ? '' : 'Minimal satu API key (satu per baris).');
  setError('pool-edit-models-' + i, 'err-pool-edit-models-' + i, okModels ? '' : 'Setiap baris model butuh ID, dan id tidak boleh duplikat dalam satu pool.');
  setError('pool-edit-budget-limit-' + i, 'err-pool-edit-budget-' + i, okBudget ? '' : 'Limit budget harus angka > 0 (kosongkan bila tanpa budget).');
  if(!okBase || !okKeys || !okModels || !okBudget){
    focusFirstInvalid([!okBase && 'pool-edit-url-' + i, !okKeys && 'pool-keys-' + i, !okModels && 'pool-edit-models-' + i, !okBudget && 'pool-edit-budget-limit-' + i].filter(Boolean));
    return;
  }
  try{
    await apiFetch('/api/pools/' + encodeURIComponent(p.name), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      // Baris model kosong → satu model default eksplisit (bukan diam-diam pertahankan model lama).
      body: JSON.stringify({ baseURL: url, model, models: models.length ? models : [{ id: model, model, baseURL: '' }], source, type, keys, split: split || undefined, budget })
    });
    toast('Model pool "' + p.name + '" disimpan.', 'ok');
    await loadPools();
  }catch(err){
    toast('Gagal menyimpan pool: ' + err.message, 'error');
  }
}
/* ---------- baris model tambahan (form pool multi-model) ---------- */
function modelRowHtml(){
  return `<div class="model-row">
    <input type="text" data-f="m-id" placeholder="ID model (mis. claude-3-5-sonnet)" autocomplete="off" aria-label="ID model tambahan">
    <input type="text" data-f="m-url" placeholder="Base URL (opsional)" list="provider-presets" autocomplete="off" aria-label="Base URL model tambahan">
    <button type="button" class="btn sm ghost" data-act="remove-model" aria-label="Hapus baris model">×</button>
  </div>`;
}
function addModelRow(){
  const rows = $('pool-models-rows');
  if(!rows) return;
  rows.insertAdjacentHTML('beforeend', modelRowHtml());
  const last = rows.querySelector('.model-row:last-child [data-f="m-id"]');
  if(last) last.focus();
}
function collectExtraModels(){
  const rows = $('pool-models-rows');
  if(!rows) return [];
  return Array.from(rows.querySelectorAll('.model-row')).map(r => {
    const id = (r.querySelector('[data-f="m-id"]').value || '').trim();
    const url = (r.querySelector('[data-f="m-url"]').value || '').trim();
    return { id, model: id, baseURL: url };
  }).filter(m => m.id || m.baseURL);
}

async function addPool(e){
  e.preventDefault();
  const name = $('pool-name').value.trim();
  const url = $('pool-url').value.trim();
  const model = $('pool-model').value.trim();
  const source = $('pool-source').value.trim();
  const type = ['mix', 'split'].includes($('pool-type').value) ? $('pool-type').value : 'single';
  const lines = $('pool-keys').value.split('\n').map(s => s.trim()).filter(Boolean);
  // Mix & split: satu baris = member/worker (model | baseURL | apiKey). Single: key polos.
  const keys = (type === 'mix' || type === 'split') ? lines.map(l => parseMixKey(l, source)) : lines;
  const split = type === 'split' ? {
    strategy: $('pool-split-strategy').value === 'decompose' ? 'decompose' : 'parallel',
    retry: Number($('pool-split-retry').value),
    planner: parseNode($('pool-split-planner').value),
    merge: parseNode($('pool-split-merge').value)
  } : null;
  // Model tambahan: baris dinamis; baris pertama = model default (dari field "Model upstream" atau nama pool).
  const extras = collectExtraModels();
  const defaultModelId = model || name;
  const okExtras = extras.every(m => m.id);
  const dupModel = (() => {
    const seen = new Set(defaultModelId ? [defaultModelId] : []);
    for(const m of extras){
      if(!m.id || seen.has(m.id)) return m.id || '(kosong)';
      seen.add(m.id);
    }
    return '';
  })();
  const models = [{ id: defaultModelId, model: defaultModelId, baseURL: '' }].concat(extras);
  // Budget (opsional): limit angka > 0; period daily/monthly. Kosong = tanpa budget.
  const budgetLimitRaw = $('pool-budget-limit').value.trim();
  let budget = null, okBudget = true;
  if(budgetLimitRaw){
    const n = Number(budgetLimitRaw);
    if(!Number.isFinite(n) || n <= 0) okBudget = false;
    else budget = { limit: n, period: $('pool-budget-period').value === 'daily' ? 'daily' : 'monthly' };
  }
  const okName = !!name, okKeys = keys.length > 0, okModels = okExtras && !dupModel;
  // Base URL pool wajib untuk tipe single (key polos tanpa baseURL sendiri);
  // pool mix/split boleh mengandalkan baseURL per baris key/model.
  const needUrl = type === 'single';
  const hasMemberBase = keys.some(k => k && typeof k === 'object' && validUrl(k.baseURL)) || extras.some(m => validUrl(m.baseURL));
  const okUrl = needUrl ? validUrl(url) : (!url ? hasMemberBase : validUrl(url));
  setError('pool-name', 'err-pool-name', okName ? '' : 'Nama model wajib diisi.');
  setError('pool-url', 'err-pool-url', needUrl
    ? (!url ? 'Base URL wajib diisi.' : (okUrl ? '' : 'Base URL harus diawali http:// atau https://'))
    : (!okUrl ? (url ? 'Base URL harus diawali http:// atau https://' : 'Isi Base URL pool atau baseURL di baris key/model.') : ''));
  setError('pool-keys', 'err-pool-keys', okKeys ? '' : 'Tambahkan minimal satu API key (satu per baris).');
  setError('pool-models-rows', 'err-pool-models', !okExtras ? 'ID model tambahan wajib diisi pada setiap baris.' : (dupModel ? 'Model id duplikat: ' + dupModel : ''));
  setError('pool-budget-limit', 'err-pool-budget', okBudget ? '' : 'Limit budget harus angka > 0 (kosongkan bila tanpa budget).');
  if(!okName || !okUrl || !okKeys || !okModels || !okBudget){
    focusFirstInvalid([!okName && 'pool-name', !okUrl && 'pool-url', !okKeys && 'pool-keys', !okModels && 'pool-models-rows', !okBudget && 'pool-budget-limit'].filter(Boolean));
    return;
  }
  try{
    await apiFetch('/api/pools', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, baseURL: url, model: defaultModelId, models, source, type, keys, split: split || undefined, budget })
    });
    toast('Model pool "' + name + '" ditambahkan (' + keys.length + ' kunci' + (models.length > 1 ? ', ' + models.length + ' model' : '') + ').', 'ok');
    $('pool-form').reset();
    $('pool-models-rows').innerHTML = '';
    $('pool-split-cfg').hidden = true;
    $('pool-model-pick').hidden = true;
    $('pool-model-pick').innerHTML = '';
    clearErrors([['pool-name', 'err-pool-name'], ['pool-url', 'err-pool-url'], ['pool-model', 'err-pool-model'], ['pool-keys', 'err-pool-keys'], ['pool-models-rows', 'err-pool-models'], ['pool-budget-limit', 'err-pool-budget']]);
    closeDrawer(false);
    setDrawerCollapsed('pool', true);
    await loadPools('pool-h-0');
  }catch(err){
    toast('Gagal menambah model pool: ' + err.message, 'error');
  }
}
async function deletePool(p){
  const yes = await confirmDialog({
    title: 'Hapus model pool?',
    message: 'Pool "' + p.name + '" beserta ' + (p.keys || []).length + ' kunci di dalamnya akan dihapus dari pools.json.',
    confirmLabel: 'Hapus pool'
  });
  if(!yes) return;
  try{
    await apiFetch('/api/pools/' + encodeURIComponent(p.name), { method: 'DELETE' });
    Object.keys(state.testResults).forEach(k => { if(k.startsWith(p.name + '::')) delete state.testResults[k]; });
    toast('Model pool "' + p.name + '" dihapus.', 'ok');
    await loadPools('pools-heading');
  }catch(err){
    toast('Gagal menghapus pool: ' + err.message, 'error');
  }
}

/* ---------- Pakai di CLI ---------- */
const CLI_TARGET_IDS = ['kilo', 'opencode'];
function targetLabel(id){
  if(id === 'kilo') return 'Kilo CLI';
  if(id === 'opencode') return 'OpenCode';
  return id || 'default';
}
function tokenForTarget(target){
  const cli = state.cli;
  if(!cli) return '<token>';
  if(cli.tokens && cli.tokens[target]) return cli.tokens[target];
  return cli.token || '<token>';
}
function buildJsonSnippet(){
  const cli = state.cli;
  const endpoint = cli ? cli.endpoint : (location.origin + '/v1');
  const token = tokenForTarget(state.jsonTarget);
  const models = {};
  // Pool multi-model: nama pool (model default) + "<pool>:<modelId>" untuk model tambahan.
  (cli && cli.pools ? cli.pools : []).forEach(p => {
    models[p.name] = { name: p.name };
    const list = (p.models && p.models.length) ? p.models : [{ id: p.model || p.name, model: p.model || p.name }];
    list.slice(1).forEach(m => { models[p.name + ':' + m.id] = { name: m.model || m.id }; });
  });
  const schema = state.jsonTarget === 'opencode' ? 'https://opencode.ai/config.json' : 'https://app.kilo.ai/config.json';
  return JSON.stringify({
    $schema: schema,
    provider: {
      'kykloo-router': {
        npm: '@ai-sdk/openai-compatible',
        name: 'Kyklóo Router',
        options: { baseURL: endpoint, apiKey: token },
        models
      }
    }
  }, null, 2);
}
function buildEnvSnippet(){
  const cli = state.cli;
  const endpoint = cli ? cli.endpoint : (location.origin + '/v1');
  const token = cli ? cli.token : '<token>';
  const firstPool = cli && cli.pools && cli.pools.length ? cli.pools[0].name : 'nama-model';
  return [
    '# CLI/IDE OpenAI-compatible mana pun (client: default)',
    `OPENAI_BASE_URL="${endpoint}"`,
    `OPENAI_API_KEY="${token}"`,
    `# nama model = nama pool di Kyklóo`,
    `# contoh: OPENAI_MODEL="${firstPool}"`
  ].join('\n');
}
async function loadCliInfo(){
  try{
    const d = await apiFetch('/api/cli-info');
    state.cli = d;
    renderCli();
  }catch(e){
    $('cli-endpoint').textContent = 'gagal memuat: ' + e.message;
    $('cli-targets').innerHTML = `<div class="muted-note" style="color:var(--magenta)">Gagal memuat info CLI: ${esc(e.message)}</div>`;
  }
}
async function loadCli(){
  await Promise.all([loadCliInfo(), loadClients(false), loadSources(), loadModelSources()]);
}
function renderCli(){
  const cli = state.cli;
  if(!cli) return;
  $('gw-endpoint').textContent = cli.endpoint;
  $('cli-endpoint').textContent = cli.endpoint;
  const su = $('sidebar-url');
  if(su) su.textContent = cli.endpoint;
  const tokEl = $('cli-token');
  tokEl.textContent = state.revealToken ? cli.token : maskToken(cli.token);
  tokEl.title = state.revealToken ? cli.token : 'token disembunyikan';
  const seeBtn = $('cli-token-see');
  seeBtn.textContent = state.revealToken ? 'Tutup' : 'Lihat';
  seeBtn.setAttribute('aria-pressed', String(state.revealToken));

  const tokens = cli.tokens || {};
  $('cli-tokens').innerHTML = CLI_TARGET_IDS.map(id => {
    const t = tokens[id] || '';
    const shown = !!state.revealTokens[id];
    const label = targetLabel(id);
    return `<div class="cli-row" data-token-client="${id}">
      <div style="min-width:0;flex:1">
        <div class="cli-label">Token ${label} <small>atribusi pemakaian</small></div>
        <div class="copy-row">
          <span class="val secret" id="cli-token-${id}" title="${shown ? '' : 'token disembunyikan'}">${esc(shown ? t : maskToken(t))}</span>
          <button type="button" class="btn sm ghost" data-token-see="${id}" aria-pressed="${shown}">${shown ? 'Tutup' : 'Lihat'}</button>
          <button type="button" class="btn sm" data-copy="client-token" data-client="${id}">Copy</button>
          <button type="button" class="btn sm danger" data-token-rotate="${id}">Putar</button>
        </div>
      </div>
    </div>`;
  }).join('');

  const targets = cli.targets || {};
  const connectedCount = CLI_TARGET_IDS.filter(id => targets[id] && targets[id].connected).length;
  $('badge-cli').textContent = connectedCount + '/2';
  $('cli-targets').innerHTML = CLI_TARGET_IDS.map(id => {
    const t = targets[id] || {};
    const label = targetLabel(id);
    let chip = '<span class="chip">Belum terhubung</span>';
    if(t.connected && t.stale) chip = '<span class="chip warn">Perlu hubungkan ulang</span>';
    else if(t.connected) chip = '<span class="chip accent">Terhubung</span>';
    let note = t.exists ? 'config sudah ada · backup .bak saat diubah' : 'file config belum ada — akan dibuat saat hubungkan';
    if(t.exists && t.connected) note = 'provider kykloo-router ada di config · backup .bak saat diubah';
    if(t.connected && t.stale) note = 'perlu hubungkan ulang — ' + (t.staleReason ? t.staleReason + ' beda' : 'config beda') + ' dengan gateway';
    let noteCls = 'cli-note';
    if(t.stale) noteCls += ' warn';
    if(t.error){ note = 'error: ' + t.error; noteCls += ' err'; }
    const actionBtn = t.connected
      ? `<button type="button" class="btn sm ${t.stale ? 'primary' : ''}" data-cli-connect="${id}">${t.stale ? 'Hubungkan ulang' : 'Perbarui koneksi'}</button>
         <button type="button" class="btn sm danger" data-cli-disconnect="${id}">Putuskan</button>`
      : `<button type="button" class="btn sm primary" data-cli-connect="${id}">Hubungkan ke ${label}</button>`;
    return `<div class="cli-target" data-target="${id}">
      <div class="cli-target-main">
        <div class="cli-target-name">${label} ${chip}</div>
        <code class="cli-path">${esc(t.path || '—')}</code>
        <span class="${noteCls}">${esc(note)}</span>
      </div>
      <div class="actions">${actionBtn}</div>
    </div>`;
  }).join('');

  $('cli-json-target').value = state.jsonTarget;
  $('cli-json').textContent = buildJsonSnippet();
  $('cli-env').textContent = buildEnvSnippet();
  if(typeof renderSettingsToken === 'function') renderSettingsToken();
}
function detectedHtml(clients){
  const list = ((clients && clients.clients) || []).filter(c => c.active || c.installed);
  if(!list.length) return '<div class="muted-note">Tidak ada CLI/agent yang terdeteksi di mesin ini. Jalankan salah satu CLI (OpenCode, Kilo, Claude Code, dll.), lalu klik <strong>↻ Scan ulang</strong> di kartu Deteksi CLI.</div>';
  return list.map(c => {
    const chips = [`<span class="chip">${c.kind === 'agent' ? 'agent' : 'cli'}</span>`];
    if(c.connected && c.stale) chips.push('<span class="chip warn">stale</span>');
    else if(c.connected) chips.push('<span class="chip ok">terhubung</span>');
    else if(c.installed) chips.push('<span class="chip">terpasang</span>');
    else chips.push('<span class="chip warn">config saja</span>');
    const meta = [];
    if(c.binary) meta.push('bin: ' + c.binary);
    if(c.configPath && c.configExists) meta.push('config: ' + c.configPath);
    else if(c.configPath) meta.push('config belum ada: ' + c.configPath);
    if(c.configDirExists && c.configDir) meta.push('dir: ' + c.configDir);
    const side = [];
    if(c.supportsConnect){
      if(c.connected) side.push(`<button type="button" class="btn sm" data-cli-connect="${esc(c.id)}">${c.stale ? 'Hubungkan ulang' : 'Perbarui'}</button>`);
      else side.push(`<button type="button" class="btn sm primary" data-cli-connect="${esc(c.id)}">Hubungkan</button>`);
    }
    const note = (c.note || '') + (c.error ? ' · error: ' + c.error : '');
    return `<div class="det-item" data-client="${esc(c.id)}">
      <div class="det-main">
        <div class="det-name">${esc(c.label)} ${chips.join('')}</div>
        <div class="det-meta">${meta.map(x => esc(x)).join(' · ') || '—'}</div>
        <div class="det-meta">${esc(note)}</div>
      </div>
      <div class="det-side">${side.join('')}</div>
    </div>`;
  }).join('');
}
function routersHtml(routers){
  const running = (routers || []).filter(r => r.running);
  if(!running.length) return '<div class="muted-note">Tidak ada router lokal yang listen di port umum.</div>';
  return running.map(r => {
    const info = r.ok ? `${r.modelCount} model` : (r.error || 'tidak merespons');
    const ref = (r.referencedBy || []).length ? ' · disebut di config/env' : '';
    return `<div class="mini-row">
      <div class="mini-main">
        <div class="mini-title">${esc(r.name)} <span class="chip ok">listen</span></div>
        <div class="mini-sub">${esc(r.url)} · ${esc(info)}${esc(ref)}</div>
      </div>
      <div class="mini-side"><span class="chip">:${Number(r.port) || 0}</span></div>
    </div>`;
  }).join('');
}
async function loadClients(force){
  try{
    const d = await apiFetch(force ? '/api/clients/scan' : '/api/clients', { method: force ? 'POST' : 'GET' });
    state.clients = d;
    renderDetected();
    if(state.tab === 'monitor') renderMonitorDetection();
    return d;
  }catch(e){
    $('cli-detected').innerHTML = `<div class="muted-note" style="color:var(--magenta)">Gagal scan CLI: ${esc(e.message)}</div>`;
    if(force) toast('Scan gagal: ' + e.message, 'error');
    return null;
  }
}
async function loadSources(){
  try{
    const d = await apiFetch('/api/sources');
    state.sources = (d && d.sources) || [];
    renderSources();
  }catch(e){
    const el = $('cli-sources');
    if(el) el.innerHTML = `<div class="muted-note" style="color:var(--magenta)">Gagal memuat sumber: ${esc(e.message)}</div>`;
  }
}
function renderSources(){
  const el = $('cli-sources');
  if(!el) return;
  const list = state.sources || [];
  if(!list.length){ el.innerHTML = '<div class="muted-note">Tidak ada sumber model. Tambahkan provider di tab Models & Keys atau hubungkan CLI — sumber model akan muncul di sini.</div>'; return; }
  el.innerHTML = list.map(s => `
    <div class="det-item" data-source="${esc(s.id)}">
      <div class="det-main">
        <div class="det-name">${esc(s.label)} <span class="chip">${esc(s.kind || 'cli')}</span></div>
        <div class="det-meta">${esc(s.defaultBaseURL || 'base URL bebas')}</div>
        <div class="det-meta">${(s.defaultModels || []).map(m => esc(m)).join(' · ') || '—'}</div>
      </div>
      <div class="det-side">
        <button type="button" class="btn sm primary" data-provision-source="${esc(s.id)}">Provision</button>
      </div>
    </div>`).join('');
  el.querySelectorAll('[data-provision-source]').forEach(btn => {
    btn.addEventListener('click', () => provisionSource(btn.getAttribute('data-provision-source'), btn));
  });
}
async function provisionSource(id, btn){
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = '…';
  try{
    const d = await apiFetch('/api/sources/' + encodeURIComponent(id) + '/provision', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    const created = (d.created || []).filter(c => c.created).length;
    const existed = (d.created || []).length - created;
    toast(`Sumber "${id}": ${created} pool baru${existed ? ', ' + existed + ' sudah ada' : ''}.`, 'ok');
    await Promise.all([loadPools(), loadSources()]);
  }catch(err){
    toast('Gagal provision sumber: ' + err.message, 'error');
  }finally{
    btn.disabled = false; btn.textContent = old;
  }
}
/* ---------- pool form: ambil model dari provider / CLI terpasang ---------- */
async function loadModelSources(){
  try{
    state.modelSources = await apiFetch('/api/model-sources');
  }catch(e){
    state.modelSources = { providers: [], clis: [] };
  }
  renderModelSourceOptions();
}
function renderModelSourceOptions(){
  const sel = $('pool-from');
  if(!sel) return;
  const cur = sel.value;
  const ms = state.modelSources || { providers: [], clis: [] };
  const provs = ms.providers || [];
  const clis = (ms.clis || []).filter(c => c.installed);
  let html = '<option value="manual">Manual — ketik nama &amp; Base URL di bawah</option>';
  if(provs.length){
    html += '<optgroup label="Provider (API key tersimpan)">' + provs.map(p =>
      `<option value="provider:${esc(p.id)}">Provider: ${esc(p.name)}${p.hasApiKey ? '' : ' — tanpa key'}</option>`).join('') + '</optgroup>';
  }
  if(clis.length){
    html += '<optgroup label="CLI terpasang">' + clis.map(c =>
      `<option value="cli:${esc(c.id)}">CLI: ${esc(c.label)}</option>`).join('') + '</optgroup>';
  }else{
    html += '<option value="" disabled>CLI terpasang — belum ada (scan di tab "Pakai di CLI")</option>';
  }
  sel.innerHTML = html;
  if(cur && Array.from(sel.options).some(o => o.value === cur)) sel.value = cur;
}
async function applyModelSource(){
  const sel = $('pool-from');
  if(!sel || !sel.value || sel.value === 'manual') return;
  const idx = sel.value.indexOf(':');
  if(idx < 0) return;
  const kind = sel.value.slice(0, idx);
  const id = sel.value.slice(idx + 1);
  const ms = state.modelSources || { providers: [], clis: [] };
  const pick = $('pool-model-pick');
  const modelInput = $('pool-model');
  const fill = (models) => {
    if(!pick || !modelInput) return;
    if(!models || !models.length){ pick.hidden = true; pick.innerHTML = ''; return; }
    pick.innerHTML = '<option value="">— pilih model (' + models.length + ') —</option>' + models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    pick.hidden = false;
    const cur = modelInput.value.trim();
    if(!cur){ modelInput.value = models[0]; }
    else if(models.includes(cur)){ pick.value = cur; }
  };
  try{
    if(kind === 'provider'){
      const p = (ms.providers || []).find(x => x.id === id);
      if(!p) return;
      if(p.baseURL) $('pool-url').value = p.baseURL;
      if(p.hasApiKey && !$('pool-keys').value.trim()){
        try{
          const kr = await apiFetch('/api/providers/' + encodeURIComponent(p.id) + '/key');
          if(kr && kr.apiKey){ $('pool-keys').value = kr.apiKey; toast('API key provider "' + p.name + '" terisi otomatis.', 'ok'); }
        }catch(e){ /* reveal key bersifat opsional */ }
      }
      const d = await apiFetch('/api/model-sources/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'provider', id }) });
      fill(d.models || []);
      if(d.warning) toast(d.warning, 'ok');
    }else if(kind === 'cli'){
      const c = (ms.clis || []).find(x => x.id === id);
      if(!c) return;
      const src = $('pool-source');
      if(src) src.value = c.id;
      if(c.defaultBaseURL) $('pool-url').value = c.defaultBaseURL;
      const d = await apiFetch('/api/model-sources/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'cli', id }) });
      fill(d.models || []);
    }
  }catch(err){
    toast('Gagal mengambil model: ' + err.message, 'error');
  }
}
function renderDetected(){
  const d = state.clients;
  if(!d) return;
  const s = d.summary || {};
  $('cli-detected-summary').textContent = `${s.installed || 0} terpasang · ${s.connected || 0} terhubung · ${s.active || 0} aktif · ${s.total || 0} dipindai · ${fmtClock(d.scannedAt)}`;
  $('cli-detected').innerHTML = detectedHtml(d);
  $('cli-routers').innerHTML = routersHtml(d.routers);
}
async function scanClientsNow(btn){
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = 'Memindai…';
  try{
    const d = await loadClients(true);
    if(d){
      const s = d.summary || {};
      toast(`Scan selesai: ${s.installed || 0} CLI terpasang, ${s.routersRunning || 0} router listen.`, 'ok');
      if(state.tab === 'monitor') loadMonitoring(false);
    }
  }finally{
    btn.disabled = false; btn.textContent = old;
  }
}
async function connectCli(target){
  const label = targetLabel(target);
  try{
    const d = await apiFetch('/api/connect/' + target, { method: 'POST' });
    toast('Terhubung ke ' + label + ' — provider ditulis ke ' + d.path, 'ok');
    await loadCli();
  }catch(err){
    toast('Gagal menghubungkan ' + label + ': ' + err.message, 'error');
  }
}
async function disconnectCli(target){
  const label = targetLabel(target);
  const t = state.cli && state.cli.targets && state.cli.targets[target];
  const yes = await confirmDialog({
    title: 'Putuskan dari ' + label + '?',
    message: 'Provider "kykloo-router" akan dihapus dari ' + ((t && t.path) || 'config') + '. Provider lain tidak disentuh; backup .bak dibuat.',
    confirmLabel: 'Putuskan'
  });
  if(!yes) return;
  try{
    const d = await apiFetch('/api/connect/' + target, { method: 'DELETE' });
    toast(d.removed ? label + ' diputuskan.' : label + ' memang belum terhubung.', 'ok');
    await loadCli();
  }catch(err){
    toast('Gagal memutuskan ' + label + ': ' + err.message, 'error');
  }
}
async function rotateToken(client){
  const id = client || 'default';
  const label = id === 'default' ? 'default' : targetLabel(id);
  const note = id === 'default'
    ? 'Token default lama langsung tidak berlaku untuk /v1. Snippet env dan CLI yang memakainya perlu diperbarui.'
    : `Token ${label} lama langsung tidak berlaku untuk /v1. Konfigurasi ${label} yang sudah terhubung diperbarui otomatis.`;
  const yes = await confirmDialog({
    title: 'Putar token ' + label + '?',
    message: note,
    confirmLabel: 'Putar token'
  });
  if(!yes) return;
  try{
    await apiFetch('/api/settings/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: id })
    });
    if(id === 'default') state.revealToken = true;
    else state.revealTokens[id] = true;
    toast('Token ' + label + ' dibuat ulang.', 'ok');
    await loadCli();
  }catch(err){
    toast('Gagal memutar token ' + label + ': ' + err.message, 'error');
  }
}

/* ---------- Monitoring ---------- */
function renderMonitorDetection(){
  const d = state.clients;
  if(!d) return;
  const s = d.summary || {};
  $('mon-detected-meta').textContent = `${s.installed || 0} terpasang · ${s.connected || 0} terhubung · ${s.active || 0}/${s.total || 0} aktif`;
  $('mon-detected').innerHTML = detectedHtml(d);
  const running = (d.routers || []).filter(r => r.running);
  $('mon-routers-meta').textContent = `${running.length} listen · dipindai ${fmtClock(d.scannedAt)}`;
  $('mon-routers').innerHTML = routersHtml(d.routers);
}
function refreshMonitorBadge(){
  return apiFetch('/api/stats?range=today').then(d => {
    if(d && d.totals) $('badge-monitor').textContent = String(d.totals.requests || 0);
  }).catch(() => {});
}
async function loadMonitoring(silent){
  // Seq counter: request lama yang selesai belakangan dibuang, bukan menimpa range terbaru.
  const seq = ++state.monSeq;
  const range = state.monRange;
  state.monLoading = true;
  $('mon-live-text').textContent = 'memuat…';
  // Probe /api/clients (scan binary + router) cukup tiap 30 detik; statistik tetap 10 detik.
  const clientsAge = state.clients ? (Date.now() - (Number(state.clients.scannedAt) || 0)) : Infinity;
  const needClients = clientsAge > 30000;
  try{
    const [stats, clients, pools, pricing, providers] = await Promise.all([
      apiFetch('/api/stats?range=' + encodeURIComponent(range)),
      needClients ? apiFetch('/api/clients') : Promise.resolve(null),
      apiFetch('/api/pools'),
      apiFetch('/api/settings/pricing').catch(() => null),
      apiFetch('/api/providers').catch(() => null)
    ]);
    if(seq !== state.monSeq) return;
    state.stats = stats;
    if(providers) state.monProviders = providers.providers.filter(p => p.id !== 'kykloo-router');
    if(clients) state.clients = clients;
    if(pricing && pricing.pricing) state.pricing = pricing.pricing;
    state.monPools = (pools && pools.pools) || {};
    state.pools = Object.values(state.monPools); // Update state.pools for key health/mapping
    pgModelOptions(); // opsi Playground ikut update pool
    renderPricingEditor();
    renderMonitorDetection();
    renderMonitoring();
    renderProviderAnalytics();
    renderKeyHealth();
    renderPoolConnections();
    $('mon-live-text').textContent = 'auto 10s · ' + fmtClock(stats.generatedAt || Date.now());
  }catch(e){
    if(seq !== state.monSeq) return;
    $('mon-live-text').textContent = 'gagal memperbarui';
    if(!silent && !state.stats){
      $('mon-kpi').innerHTML = `<div class="empty error" style="grid-column:1/-1"><div class="empty-ico" aria-hidden="true">${svgIcon('alert')}</div><p>Gagal memuat monitoring.</p><span>${esc(e.message)}</span></div>`;
    }
    if(!silent) toast('Gagal memuat monitoring: ' + e.message, 'error');
  }finally{
    if(seq === state.monSeq) state.monLoading = false;
  }
}
/* ---------- Harga per 1M token (USD) — editor pricing & estimasi biaya ---------- */
let pricingRenderedJson = '';
function pricingRowHtml(model, prompt, completion){
  return `<div class="pricing-row" style="display:flex;gap:8px;margin-bottom:8px;flex-wrap:wrap">
    <input type="text" class="pricing-model" value="${esc(model || '')}" placeholder="nama model upstream (mis. gpt-4o)" aria-label="Nama model" style="flex:2;min-width:160px">
    <input type="number" class="pricing-prompt" min="0" step="0.01" value="${prompt === undefined || prompt === null ? '' : prompt}" placeholder="prompt $/1M" aria-label="Harga prompt" style="flex:1;min-width:110px">
    <input type="number" class="pricing-completion" min="0" step="0.01" value="${completion === undefined || completion === null ? '' : completion}" placeholder="completion $/1M" aria-label="Harga completion" style="flex:1;min-width:110px">
    <button type="button" class="btn sm ghost pricing-del" aria-label="Hapus baris harga">×</button>
  </div>`;
}
function bindPricingRows(){
  const rows = $('pricing-rows');
  if(!rows) return;
  rows.querySelectorAll('.pricing-del').forEach(b => b.addEventListener('click', (e) => {
    const row = e.currentTarget.closest('.pricing-row');
    if(row) row.remove();
    if(!rows.querySelector('.pricing-row')){
      rows.innerHTML = pricingRowHtml('', undefined, undefined);
      bindPricingRows();
    }
  }));
}
// Render hanya saat peta harga berubah — edit user yang belum disimpan tidak ditimpa polling 10s.
function renderPricingEditor(){
  const rows = $('pricing-rows');
  if(!rows) return;
  const json = JSON.stringify(state.pricing || {});
  if(json === pricingRenderedJson) return;
  pricingRenderedJson = json;
  const entries = Object.entries(state.pricing || {});
  const list = entries.length ? entries : [['', undefined, undefined]];
  rows.innerHTML = list.map(([m, v]) => pricingRowHtml(m, v && v.prompt, v && v.completion)).join('');
  bindPricingRows();
}
async function savePricing(){
  const pricing = {};
  let invalid = false;
  document.querySelectorAll('#pricing-rows .pricing-row').forEach(row => {
    const model = row.querySelector('.pricing-model').value.trim();
    const promptRaw = row.querySelector('.pricing-prompt').value.trim();
    const completionRaw = row.querySelector('.pricing-completion').value.trim();
    if(!model && !promptRaw && !completionRaw) return; // baris benar-benar kosong → lewati
    const prompt = Number(promptRaw === '' ? 0 : promptRaw);
    const completion = Number(completionRaw === '' ? 0 : completionRaw);
    if(!model || !Number.isFinite(prompt) || prompt < 0 || !Number.isFinite(completion) || completion < 0){ invalid = true; return; }
    pricing[model] = { prompt, completion };
  });
  if(invalid){ toast('Setiap baris harga butuh nama model dan angka >= 0.', 'error'); return; }
  try{
    const d = await apiFetch('/api/settings/pricing', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pricing }) });
    state.pricing = (d && d.pricing) || pricing;
    pricingRenderedJson = ''; // paksa render ulang setelah simpan
    renderPricingEditor();
    toast('Harga model disimpan (' + Object.keys(state.pricing).length + ' model).', 'ok');
  }catch(err){
    toast('Gagal menyimpan harga: ' + err.message, 'error');
  }
}
function fmtMoney(v){
  const n = Number(v) || 0;
  return '$' + (n >= 100 ? n.toFixed(2) : n.toFixed(4));
}
function kpiHtml(label, value, sub, cls){
  return `<div class="kpi ${cls || ''}"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${esc(value)}</div><div class="kpi-sub">${sub || ''}</div></div>`;
}
function renderMonitoring(){
  const s = state.stats;
  if(!s || !s.totals) return;
  const t = s.totals;
  $('badge-monitor').textContent = String(t.requests || 0);
  $('badge-monitor').title = t.requests + ' request pada rentang "' + s.range + '"';

  const errCls = t.error_rate > 10 ? 'err' : (t.error_rate > 0 ? 'warn' : '');
  $('mon-kpi').innerHTML = [
    kpiHtml('Request', fmtInt(t.requests), `${fmtInt(t.ok)} ok · ${fmtInt(t.errors)} error`),
    kpiHtml('Total token', fmtNum(t.total_tokens), `in ${fmtNum(t.prompt_tokens)} · out ${fmtNum(t.completion_tokens)}<br>${fmtInt(t.upstream_requests)} upstream · ${fmtInt(t.estimated_requests)} estimasi`),
    kpiHtml('Error rate', (Number(t.error_rate) || 0).toFixed(1) + '%', `${fmtInt(t.errors)} dari ${fmtInt(t.requests)} request`, errCls),
    kpiHtml('Rata-rata latensi', fmtMs(t.avg_latency_ms), `${fmtInt(t.clients)} CLI · ${fmtInt(t.pools)} pool`),
    kpiHtml('Rata-rata TTFT', t.avg_ttft_ms ? fmtMs(t.avg_ttft_ms) : '—', 'token pertama (stream) / full (non-stream)'),
    kpiHtml('Failover / cooldown', fmtInt(t.failovers) + ' / ' + fmtInt(t.cooling), `${fmtInt(t.failovers)} failover · ${fmtInt(t.cooling)} cooldown`, t.cooling > 0 ? 'warn' : ''),
    kpiHtml('Estimasi biaya', fmtMoney(t.estimated_cost), `${fmtInt(t.priced_requests)} request berharga · ${fmtInt(t.unpriced_requests)} tanpa harga · atur di kartu "Harga per 1M Token"`, (t.requests > 0 && t.priced_requests === 0) ? 'warn' : '')
  ].join('');

  // ----- chart -----
  const buckets = Array.isArray(s.buckets) ? s.buckets : [];
  const hourly = s.range === 'today' || s.range === '24h';
  // Mode grafik: 'token' (default) atau 'cost' (estimasi biaya per bucket).
  const costMode = state.chartMode === 'cost';
  const maxTok = buckets.reduce((m, b) => Math.max(m, costMode ? (Number(b.estimated_cost) || 0) : (Number(b.total_tokens) || 0)), 0);
  const totalCost = buckets.reduce((acc, b) => acc + (Number(b.estimated_cost) || 0), 0);
  $('mon-chart-meta').textContent = buckets.length
    ? (costMode ? `estimasi ${fmtMoney(totalCost)} · ${buckets.length} bucket` : `${fmtNum(t.total_tokens)} token · ${buckets.length} bucket`)
    : '';
  if(!buckets.length){
    $('mon-chart').innerHTML = '<div class="mon-note">Belum ada pemakaian pada rentang ini. Jalankan request lewat gateway <code>/v1/chat/completions</code> untuk melihat grafik.</div>';
  }else{
    const labelStep = Math.max(1, Math.ceil(buckets.length / 14));
    const barCols = buckets.map((b) => {
      const total = Number(b.total_tokens) || 0;
      const pin = Number(b.prompt_tokens) || 0;
      const pout = Number(b.completion_tokens) || 0;
      const cost = Number(b.estimated_cost) || 0;
      const val = costMode ? cost : total;
      const h = maxTok > 0 ? Math.max(val > 0 ? 4 : 2, Math.round((val / maxTok) * 100)) : 2;
      const inPct = total > 0 ? Math.round((pin / total) * 100) : 0;
      const outPct = total > 0 ? 100 - inPct : 0;
      const tip = costMode
        ? `${fmtBucket(b.t, hourly)} · ${fmtInt(b.requests)} req · biaya ${fmtMoney(cost)}`
        : `${fmtBucket(b.t, hourly)} · ${fmtInt(b.requests)} req · in ${fmtInt(pin)} / out ${fmtInt(pout)} token · ${fmtMs(b.avg_latency_ms)}`;
      return `<div class="chart-col${val > 0 ? '' : ' is-empty'}" title="${esc(tip)}"><div class="chart-stack" style="height:${h}%"><div class="chart-seg in" style="height:${inPct}%"></div><div class="chart-seg out" style="height:${outPct}%"></div></div></div>`;
    }).join('');
    const labelCols = buckets.map((b, i) => `<span>${i % labelStep === 0 ? esc(fmtBucket(b.t, hourly)) : ''}</span>`).join('');
    $('mon-chart').innerHTML = `<div class="chart-inner" style="--n:${buckets.length}">
      <div class="chart-bars">${barCols}</div>
      <div class="chart-labels">${labelCols}</div>
    </div>`;
    // Grafik bisa digeser horizontal; mulai dari bucket terbaru (kanan).
    const scroller = $('mon-chart');
    scroller.scrollLeft = scroller.scrollWidth;
  }

  // ----- pools & key health -----
  const byPool = Array.isArray(s.byPool) ? s.byPool : [];
  const monPools = state.monPools || {};
  const poolRows = [];
  const seenPools = new Set();
  byPool.forEach(p => {
    seenPools.add(p.pool);
    const mp = monPools[p.pool];
    const keys = mp && Array.isArray(mp.keys) ? mp.keys : [];
    const now = Date.now();
    const active = keys.filter(k => !k.cooldownUntil || k.cooldownUntil <= now).length;
    const keyChip = keys.length
      ? `<span class="chip ${active === keys.length ? 'ok' : 'warn'}">${active}/${keys.length} key aktif</span>`
      : '';
    const errChip = p.errors > 0 ? `<span class="chip err">${fmtInt(p.errors)} err</span>` : '';
    // Biaya estimasi per pool (dari pricing settings) + chip budget bila pool punya budget.
    const costChip = Number(p.estimated_cost) > 0 ? `<span class="chip" title="Estimasi biaya pada rentang ini">${fmtMoney(p.estimated_cost)}</span>` : '';
    const mpBudget = mp && mp.budget && Number(mp.budget.limit) > 0 ? mp.budget : null;
    const budgetMonChip = mpBudget ? `<span class="chip accent" title="Budget ${esc(String(mpBudget.currency || 'USD'))} per ${esc(mpBudget.period)}">budget ${fmtMoney(mpBudget.limit)}</span>` : '';
    poolRows.push(`<div class="mini-row">
      <div class="mini-main">
        <div class="mini-title">${esc(p.pool)} ${errChip}</div>
        <div class="mini-sub">${fmtInt(p.requests)} req · ${fmtNum(p.total_tokens)} token (in ${fmtNum(p.prompt_tokens)} / out ${fmtNum(p.completion_tokens)}) · ${fmtMs(p.avg_latency_ms)}</div>
        <div class="mini-sub">failover ${fmtInt(p.failovers)} · cooling ${fmtInt(p.cooling)} · estimasi ${fmtInt(p.estimated_requests)}</div>
      </div>
      <div class="mini-side">${keyChip} ${costChip} ${budgetMonChip}</div>
    </div>`);
  });
  Object.keys(monPools).forEach(name => {
    if(seenPools.has(name)) return;
    const mp = monPools[name] || {};
    const keys = Array.isArray(mp.keys) ? mp.keys : [];
    const now = Date.now();
    const active = keys.filter(k => !k.cooldownUntil || k.cooldownUntil <= now).length;
    poolRows.push(`<div class="mini-row">
      <div class="mini-main">
        <div class="mini-title">${esc(name)} <span class="chip">belum ada pemakaian</span></div>
        <div class="mini-sub">${esc(mp.baseURL || '—')} · model ${esc(mp.model || name)}</div>
      </div>
      <div class="mini-side"><span class="chip ${keys.length && active === keys.length ? 'ok' : (keys.length ? 'warn' : 'err')}">${active}/${keys.length} key aktif</span></div>
    </div>`);
  });
  $('mon-pools-meta').textContent = `${Object.keys(monPools).length} pool · ${byPool.length} terpakai`;
  $('mon-pools').innerHTML = poolRows.join('') || '<div class="mon-note">Belum ada pool.</div>';

  // ----- latency per bucket -----
  const latRows = buckets.filter(b => b.requests > 0).slice(-12).reverse().map(b => (
    `<div class="mini-row">
      <div class="mini-main">
        <div class="mini-title">${esc(fmtBucket(b.t, hourly))}</div>
        <div class="mini-sub">${fmtInt(b.requests)} req · ${fmtInt(b.errors)} err</div>
      </div>
      <div class="mini-side"><span class="chip">${fmtMs(b.avg_latency_ms)}</span></div>
    </div>`
  ));
  $('mon-latency-meta').textContent = latRows.length ? '12 terakhir' : '';
  $('mon-latency').innerHTML = latRows.join('') || '<div class="mon-note">Belum ada data latensi.</div>';

  // ----- per CLI -----
  const byClient = Array.isArray(s.byClient) ? s.byClient : [];
  $('mon-clients-meta').textContent = byClient.length ? `${byClient.length} CLI` : '';
  $('mon-byclient').innerHTML = byClient.length ? byClient.map(c => {
    const errChip = c.errors > 0 ? `<span class="chip err">${fmtInt(c.errors)} err</span>` : `<span class="chip ok">0 err</span>`;
    return `<div class="mini-row">
      <div class="mini-main">
        <div class="mini-title">${esc(c.client || 'default')} ${c.client === 'default' ? '<span class="chip">token default</span>' : ''}</div>
        <div class="mini-sub">${fmtInt(c.requests)} req · ${fmtNum(c.total_tokens)} token (in ${fmtNum(c.prompt_tokens)} / out ${fmtNum(c.completion_tokens)}) · ${fmtMs(c.avg_latency_ms)}${c.avg_ttft_ms ? ' · ttft ' + fmtMs(c.avg_ttft_ms) : ''}</div>
      </div>
      <div class="mini-side">${errChip}</div>
    </div>`;
  }).join('') : '<div class="mon-note">Belum ada pemakaian per CLI.</div>';

  // ----- failover / cooldown / error events -----
  const events = (s.recent || []).filter(e => e.failovers > 0 || e.cooling > 0 || !e.ok).slice(0, 8);
  $('mon-events-meta').textContent = events.length ? `${events.length} event` : '';
  $('mon-events').innerHTML = events.length ? events.map(e => (
    `<div class="mini-row">
      <div class="mini-main">
        <div class="mini-title">${esc(e.pool || '(tanpa pool)')} → HTTP ${fmtInt(e.status)} ${e.ok ? '' : '<span class="chip err">gagal</span>'}</div>
        <div class="mini-sub">${esc(e.client || 'default')} · failover ${fmtInt(e.failovers)} · cooling ${fmtInt(e.cooling)} · ${fmtMs(e.latencyMs)} · ${fmtClock(e.time)}</div>
        ${e.error ? `<div class="mini-sub"><span class="err">${esc(truncate(e.error, 140))}</span></div>` : ''}
      </div>
    </div>`
  )).join('') : '<div class="mon-note">Tidak ada failover, cooldown, atau error pada rentang ini.</div>';

  // ----- recent table -----
  const recent = Array.isArray(s.recent) ? s.recent : [];
  $('mon-recent-meta').textContent = `${recent.length} terbaru · ${fmtClock(s.generatedAt || Date.now())}`;
  if(!recent.length){
    $('mon-recent').innerHTML = '<div class="mon-note">Belum ada aktivitas. Kirim request pertama lewat gateway /v1/chat/completions — riwayat pemakaian akan muncul di sini.</div>';
  }else{
    const rows = recent.map(e => {
      const statusTxt = e.ok ? String(e.status || 200) : ('ERR ' + (e.status || 0));
      const statusCls = e.ok ? '' : 'err';
      const title = `${e.pool || ''}${e.model && e.model !== e.pool ? ' → ' + e.model : ''}${e.error ? ' · ' + e.error : ''}`;
      return `<div class="mono-tr" title="${esc(title)}">
        <span class="nm">${esc(e.pool || (e.providers || []).map(providerName).join(', ') || '(tanpa pool)')}${e.stream ? ' <span class="dim">· stream</span>' : ''}</span>
        <span>${esc(e.client || 'default')}</span>
        <span class="num">${fmtInt(e.prompt_tokens)}/${fmtInt(e.completion_tokens)}</span>
        <span class="num">${fmtMs(e.latencyMs)}</span>
        <span class="${statusCls}">${esc(statusTxt)}${e.source === 'estimated' ? ' <span class="dim">est</span>' : ''}</span>
        <span class="num">${fmtClock(e.time)}</span>
      </div>`;
    }).join('');
    const scrollTop = $('mon-recent').scrollTop;
    $('mon-recent').innerHTML = `<div class="mono-table">
      <div class="mono-head"><span>Pool / Provider</span><span>CLI</span><span class="num">Tok in/out</span><span class="num">Latensi</span><span>Status</span><span class="num">Waktu</span></div>
      ${rows}
    </div>`;
    $('mon-recent').scrollTop = scrollTop;
  }
}

/* ---------- delegasi event global ---------- */
document.addEventListener('click', (e) => {
  const drawerToggle = e.target.closest('[data-drawer-toggle]');
  if(drawerToggle){ e.preventDefault(); toggleDrawer(drawerToggle.dataset.drawerToggle); return; }
  const openBtn = e.target.closest('[data-open]');
  if(openBtn){ openDrawer(openBtn.dataset.open, openBtn); return; }
  if(e.target.closest('[data-close]')){ closeDrawer(true); return; }
  const refreshBtn = e.target.closest('[data-refresh]');
  if(refreshBtn){
    const which = refreshBtn.dataset.refresh;
    if(which === 'providers') loadProviders();
    else if(which === 'pools') loadPools();
    else if(which === 'cli') loadCli();
    return;
  }
  const fetchBtn = e.target.closest('[data-fetch]');
  if(fetchBtn){ fetchModelsFor(fetchBtn.dataset.fetch, fetchBtn); return; }
  const copyBtn = e.target.closest('[data-copy]');
  if(copyBtn){
    const kind = copyBtn.dataset.copy;
    if(kind === 'endpoint') copyText(state.cli ? state.cli.endpoint : $('gw-endpoint').textContent, 'URL endpoint');
    else if(kind === 'token') copyText(state.cli ? state.cli.token : '', 'Token default');
    else if(kind === 'client-token'){
      const cid = copyBtn.dataset.client;
      copyText(state.cli && state.cli.tokens ? state.cli.tokens[cid] : '', 'Token ' + targetLabel(cid));
    }
    else if(kind === 'json') copyText(buildJsonSnippet(), 'Config JSON');
    else if(kind === 'env') copyText(buildEnvSnippet(), 'Snippet env');
    return;
  }
  const tokSee = e.target.closest('[data-token-see]');
  if(tokSee){ const id = tokSee.dataset.tokenSee; state.revealTokens[id] = !state.revealTokens[id]; renderCli(); return; }
  const tokRot = e.target.closest('[data-token-rotate]');
  if(tokRot){ rotateToken(tokRot.dataset.tokenRotate); return; }
  const connBtn = e.target.closest('[data-cli-connect]');
  if(connBtn){ connBtn.disabled = true; connectCli(connBtn.dataset.cliConnect).finally(() => { connBtn.disabled = false; }); return; }
  const discBtn = e.target.closest('[data-cli-disconnect]');
  if(discBtn){ disconnectCli(discBtn.dataset.cliDisconnect); return; }
});

$('pool-from').addEventListener('change', applyModelSource);
$('pool-model-pick').addEventListener('change', (e) => {
  if(e.target.value) $('pool-model').value = e.target.value;
});
$('cli-token-see').addEventListener('click', () => {
  state.revealToken = !state.revealToken;
  renderCli();
});
$('cli-token-rotate').addEventListener('click', () => rotateToken('default'));
$('cli-json-target').addEventListener('change', (e) => {
  state.jsonTarget = e.target.value === 'opencode' ? 'opencode' : 'kilo';
  renderCli();
});
$('cli-scan').addEventListener('click', (e) => { scanClientsNow(e.currentTarget); });
$('mon-range').addEventListener('change', (e) => {
  state.monRange = e.target.value;
  loadMonitoring(false);
});
$('mon-refresh').addEventListener('click', () => { loadMonitoring(false); });
$('pricing-add').addEventListener('click', () => {
  $('pricing-rows').insertAdjacentHTML('beforeend', pricingRowHtml('', undefined, undefined));
  bindPricingRows();
});
$('pricing-save').addEventListener('click', savePricing);
document.querySelectorAll('.chart-mode-btn').forEach(b => b.addEventListener('click', () => {
  state.chartMode = b.dataset.mode === 'cost' ? 'cost' : 'token';
  document.querySelectorAll('.chart-mode-btn').forEach(x => x.classList.toggle('is-active', x === b));
  renderMonitoring();
}));
$('sources-refresh').addEventListener('click', () => { loadSources(); });

/* ---------- monitoring auto-refresh (10s saat tab aktif) ---------- */
setInterval(() => {
  if(state.tab === 'monitor' && !document.hidden) loadMonitoring(true);
}, 10000);

/* ---------- cooldown ticker ---------- */
setInterval(() => {
  const now = Date.now();
  document.querySelectorAll('.key-status[data-cd]').forEach(el => {
    const until = Number(el.dataset.cd);
    const left = until - now;
    if(left <= 0){
      el.removeAttribute('data-cd');
      el.classList.remove('warn');
      el.classList.add('accent');
      el.textContent = 'aktif';
      const item = el.closest('.key-item');
      if(item) item.classList.remove('cooling');
    }else{
      el.textContent = 'cooldown ' + Math.ceil(left / 1000) + 's';
    }
  });
}, 500);

/* ---------- quick connect ---------- */
let quickConnectPresets = [];
async function loadQuickConnect(){
  try{
    const d = await apiFetch('/api/quick-connect');
    quickConnectPresets = d.presets || [];
    renderQuickConnect();
  }catch(e){
    $('quickconnect-presets').innerHTML = `<div class="empty error"><div class="empty-ico">${svgIcon('alert')}</div><p>Gagal memuat preset.</p><span>${esc(e.message)}</span></div>`;
  }
}
function renderQuickConnect(){
  const el = $('quickconnect-presets');
  if(!el) return;
  // Sinkronkan kelas collapsed dengan state — kalau tidak, grid tetap display:none.
  el.classList.toggle('collapsed', !!qcCollapsed);
  if(qcCollapsed){ el.innerHTML = ''; return; }
  if(!quickConnectPresets.length){
    el.innerHTML = '<div class="empty"><div class="empty-ico">' + svgIcon('empty') + '</div><p>Belum ada preset.</p><span>Tambahkan provider lewat form di bawah.</span></div>';
    return;
  }
  el.innerHTML = quickConnectPresets.map(p => `
    <div class="qc-card" data-preset="${esc(p.id)}" role="button" tabindex="0" aria-label="Quick connect ${esc(p.label)}">
      <div class="qc-icon">${p.icon}</div>
      <div class="qc-label">${esc(p.label)}</div>
      <div class="qc-base">${esc(p.baseURL)}</div>
      <div class="qc-models">${(p.models || []).slice(0, 3).map(m => esc(m)).join(' · ')}</div>
    </div>
  `).join('');
  el.querySelectorAll('.qc-card').forEach(card => {
    card.addEventListener('click', () => openQuickConnectDialog(card.dataset.preset));
    card.addEventListener('keydown', (e) => {
      if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); openQuickConnectDialog(card.dataset.preset); }
    });
  });
}
$('qc-toggle').addEventListener('click', () => {
  qcCollapsed = !qcCollapsed;
  const btn = $('qc-toggle');
  btn.setAttribute('aria-expanded', String(!qcCollapsed));
  btn.textContent = qcCollapsed ? 'Buka' : 'Tutup';
  renderQuickConnect();
});

let qcActivePreset = null;
function openQuickConnectDialog(presetId){
  const preset = quickConnectPresets.find(p => p.id === presetId);
  if(!preset) return;
  // Dialog Quick Connect sekarang terpisah dari #confirm — tidak bentrok listener/style.
  const dlg = $('quick-connect-dialog');
  if(!dlg){ // fallback aman bila markup belum termuat
    submitQuickConnect(presetId);
    return;
  }
  qcActivePreset = presetId;
  const titleEl = $('qc-title');
  const labelEl = $('qc-preset-label');
  if(titleEl) titleEl.textContent = 'Quick Connect: ' + preset.label;
  if(labelEl) labelEl.textContent = preset.baseURL || '';
  const modelSel = $('qc-model');
  if(modelSel){
    const firstModel = (preset.models && preset.models[0]) || '';
    modelSel.innerHTML = `<option value="">Default: ${esc(firstModel)}</option>` +
      (preset.models || []).map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
  }
  const nameInput = $('qc-poolname');
  if(nameInput){
    nameInput.value = '';
    nameInput.placeholder = preset.id + ':' + ((preset.models && preset.models[0]) || 'model');
  }
  const keyInput = $('qc-apikey');
  if(keyInput) keyInput.value = '';
  const qcForm = dlg.querySelector('form');
  const qcOnSubmit = (ev) => {
    const submitterValue = ev.submitter ? ev.submitter.value : 'ok';
    if(submitterValue !== 'ok') return;
    const k = $('qc-apikey');
    if(k && !k.value.trim()){
      ev.preventDefault(); // dialog tetap terbuka, isian tidak hilang
      toast('API key wajib diisi.', 'error');
      k.focus();
    }
  };
  if(qcForm) qcForm.addEventListener('submit', qcOnSubmit);
  const onClose = () => {
    dlg.removeEventListener('close', onClose);
    if(qcForm) qcForm.removeEventListener('submit', qcOnSubmit);
    if(dlg.returnValue === 'ok' && qcActivePreset) submitQuickConnect(qcActivePreset);
    qcActivePreset = null;
  };
  dlg.addEventListener('close', onClose);
  dlg.returnValue = 'cancel';
  dlg.showModal();
  setTimeout(() => { const inp = $('qc-apikey'); if(inp) inp.focus(); }, 100);
}
async function submitQuickConnect(presetId){
  // Guard null-check: elemen dialog mungkin belum ada / sudah ditutup.
  const keyEl = $('qc-apikey'), modelEl = $('qc-model'), nameEl = $('qc-poolname');
  const apiKey = keyEl ? keyEl.value.trim() : '';
  const model = modelEl ? modelEl.value.trim() : '';
  const poolName = nameEl ? nameEl.value.trim() : '';
  if(!apiKey){ toast('API key wajib diisi.', 'error'); return; }
  try{
    const d = await apiFetch('/api/quick-connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presetId, apiKey, model, poolName })
    });
    const preset = quickConnectPresets.find(p => p.id === presetId);
    toast(`✓ ${preset.label} terhubung — pool "${d.pool.name}" dibuat.`, 'ok');
    await loadPools();
  }catch(err){
    toast('Gagal quick connect: ' + err.message, 'error');
  }
}

/* ---------- key health ---------- */
function renderKeyHealth(){
  const el = $('key-health-grid');
  if(!el) return;
  const pools = state.pools || [];
  if(!pools.length){
    el.innerHTML = '<div class="empty"><div class="empty-ico">' + svgIcon('empty') + '</div><p>Belum ada pool.</p><span>Tambahkan model pool untuk melihat kesehatan key.</span></div>';
    return;
  }
  const now = Date.now();
  let totalKeys = 0;
  let totalActive = 0;
  el.innerHTML = pools.map(p => {
    const keys = p.keys || [];
    const active = keys.filter(k => !k.cooldownUntil || k.cooldownUntil <= now).length;
    totalKeys += keys.length;
    totalActive += active;
    const total = keys.length || 1;
    const healthPct = Math.round((active / total) * 100);
    const healthClass = healthPct >= 80 ? 'healthy' : (healthPct >= 50 ? 'warning' : 'critical');
    const statusChips = [];
    // F4 fix: Handle 0 keys case properly
    if(keys.length === 0){
      statusChips.push('<span class="chip">belum ada key</span>');
    }else if(active === total){
      statusChips.push('<span class="chip ok">semua aktif</span>');
    }else if(active === 0){
      statusChips.push('<span class="chip err">semua cooldown</span>');
    }else{
      statusChips.push(`<span class="chip warn">${active}/${total} aktif</span>`);
    }
    return `
      <div class="key-health-card" role="article" aria-label="Key health for pool ${esc(p.name)}">
        <div class="key-health-header">
          <div class="key-health-pool">${esc(p.name)}</div>
          <div class="key-health-status">${statusChips.join('')}</div>
        </div>
        <div class="key-health-bar" role="progressbar" aria-valuenow="${healthPct}" aria-valuemin="0" aria-valuemax="100" aria-label="Key health percentage">
          <div class="key-health-fill ${healthClass}" style="width:${healthPct}%"></div>
        </div>
        <div class="key-health-stats">
          <span>${keys.length} key</span>
          <span>${active} aktif</span>
          <span>${keys.length - active} cooldown</span>
        </div>
      </div>
    `;
  }).join('');
  // F5 fix: Populate meta span
  const metaEl = $('key-health-meta');
  if(metaEl) metaEl.textContent = `${pools.length} pool · ${totalKeys} key · ${totalActive} aktif`;
}

/* ---------- connection pool → model (hanya ilustrasi, tanpa panggilan API upstream) ---------- */
// Model dianggap "sedang dipakai" bila punya request ≤ 15 menit terakhir (dari usage.jsonl via /api/stats).
const CONN_ACTIVE_MS = 15 * 60 * 1000;

// Merek provider berdasarkan hostname Base URL atau source — logo inline SVG (zero-dep, offline).
const PROVIDER_BRANDS = [
  { match: 'api.openai.com', name: 'OpenAI', color: '#10a37f', icon: '<circle cx="12" cy="12" r="8" fill="none" stroke="@C@" stroke-width="2.5"/><circle cx="12" cy="12" r="3" fill="@C@"/>' },
  { match: 'api.anthropic.com', name: 'Anthropic', color: '#d97757', icon: '<path d="M12 4 L20 19 H4 Z" fill="@C@"/>' },
  { match: 'api.deepseek.com', name: 'DeepSeek', color: '#4d6bfe', icon: '<path d="M4 14 Q8 8 12 14 T20 14" fill="none" stroke="@C@" stroke-width="2.5"/>' },
  { match: 'generativelanguage.googleapis.com', name: 'Gemini', color: '#4285f4', icon: '<path d="M12 3 L14 10 L21 12 L14 14 L12 21 L10 14 L3 12 L10 10 Z" fill="@C@"/>' },
  { match: 'openrouter.ai', name: 'OpenRouter', color: '#6466f1', icon: '<path d="M4 12 H17 M13 6 L19 12 L13 18" fill="none" stroke="@C@" stroke-width="2.5" stroke-linecap="round"/>' },
  { match: 'api.groq.com', name: 'Groq', color: '#f55036', icon: '<path d="M13 2 L5 13 H11 L10 22 L19 10 H12 Z" fill="@C@"/>' },
  { match: 'localhost:11434', name: 'Ollama', color: '#a78bfa', icon: '<ellipse cx="12" cy="13" rx="7" ry="8" fill="@C@"/><circle cx="9.5" cy="10.5" r="1.4" fill="#11161d"/><circle cx="14.5" cy="10.5" r="1.4" fill="#11161d"/>' },
  { match: 'api.inferway.ai', name: 'Inferway', color: '#39ffcc', icon: '<circle cx="12" cy="12" r="9" fill="none" stroke="@C@" stroke-width="2"/><path d="M12 16 V8 M8.5 11.5 L12 8 L15.5 11.5" fill="none" stroke="@C@" stroke-width="2" stroke-linecap="round"/>' },
  { match: 'freebuff.llm.pm', name: 'FreeBuff', color: '#f59e0b', icon: '<rect x="4" y="9" width="16" height="11" rx="2" fill="@C@"/><path d="M12 6 V20 M4 13 H20" stroke="#11161d" stroke-width="2" fill="none"/>' }
];

function providerBrand(baseURL, source){
  const url = String(baseURL || '').toLowerCase();
  const src = String(source || '').toLowerCase();
  for(const b of PROVIDER_BRANDS){
    const m = b.match.toLowerCase();
    if(url.includes(m) || src === m.split('.')[0]) return b;
  }
  if(src) return { name: src, color: '#8b949e', icon: '<rect x="4" y="4" width="16" height="16" rx="4" fill="@C@"/><text x="12" y="16.5" text-anchor="middle" font-size="10" font-weight="700" fill="#11161d">@I@</text>' };
  return { name: 'Provider', color: '#39ffcc', icon: '<rect x="4" y="4" width="16" height="16" rx="4" fill="@C@"/><path d="M12 8 V16 M8 12 H16" stroke="#11161d" stroke-width="2" stroke-linecap="round"/>' };
}

function brandLogo(b, x, y, size){
  const s = (size || 18) / 24;
  const icon = b.icon.replace(/@C@/g, b.color).replace(/@I@/g, esc(String(b.name || 'K').charAt(0).toUpperCase()));
  return `<g transform="translate(${x},${y}) scale(${s})">${icon}</g>`;
}

function providerName(id){
  if(id === null) return 'Provider tidak diketahui';
  return (state.monProviders || []).find(p => p.id === id)?.name || id;
}

function providerCatalog(){
  const catalog = new Map((state.monProviders || []).map(p => [p.id, null]));
  for(const stat of state.stats?.byProvider || []) catalog.set(stat.provider, stat);
  return catalog;
}

function renderProviderSelect(select, catalog, allLabel){
  const previous = select.value;
  select.innerHTML = (allLabel ? `<option value="">${allLabel}</option>` : '') +
    [...catalog.keys()].map(id => `<option value="${esc(JSON.stringify(id))}">${esc(providerName(id))}</option>`).join('');
  if([...select.options].some(option => option.value === previous)) select.value = previous;
}

function renderProviderAnalytics(){
  const catalog = providerCatalog();
  const select = $('mon-provider');
  renderProviderSelect(select, catalog, 'Semua provider');
  const rows = [...catalog.entries()].filter(([id]) => !select.value || JSON.stringify(id) === select.value);
  $('mon-byprovider').innerHTML = rows.length ? `<table class="provider-stats">
    <thead><tr><th>Provider</th><th>Panggilan</th><th>Berhasil</th><th>Latensi rata-rata</th><th>Token</th><th>Estimasi biaya</th><th>Terakhir dipakai</th></tr></thead>
    <tbody>${rows.map(([id, stat]) => stat ? `<tr>
      <th scope="row">${esc(providerName(id))}</th>
      <td>${fmtInt(stat.requests)}</td><td>${(100 - stat.error_rate).toFixed(1)}%</td>
      <td>${fmtMs(stat.avg_latency_ms)}</td><td>${fmtInt(stat.total_tokens)}</td><td>${fmtMoney(stat.estimated_cost)}</td>
      <td>${esc(new Date(stat.lastUsedAt).toLocaleString('id-ID'))}</td>
    </tr>` : `<tr><th scope="row">${esc(providerName(id))}</th><td colspan="6">Belum ada trafik</td></tr>`).join('')}</tbody>
    </table>` : '<div class="mon-note">Belum ada provider terdaftar.</div>';
}

function renderProviderConnections(el, meta, select){
  const catalog = providerCatalog();
  renderProviderSelect(select, catalog);
  if(!select.value){
    meta.textContent = '';
    el.innerHTML = '<div class="mon-note">Belum ada provider terdaftar.</div>';
    return;
  }
  const id = JSON.parse(select.value);
  const name = providerName(id);
  const routes = (state.stats?.providerRoutes || []).filter(route => route.provider === id);
  meta.textContent = routes.length ? fmtInt(catalog.get(id).requests) + ' panggilan upstream' : 'Belum ada trafik';
  if(!routes.length){
    el.innerHTML = `<div class="mon-note">${esc(name)} · Belum ada trafik pada rentang ini.</div>`;
    return;
  }

  const columns = [18, 260, 502, 744];
  const rowHeight = 60;
  const width = 208;
  const height = 42 + routes.length * rowHeight;
  const headers = ['CLI / PLAYGROUND', 'POOL', 'PROVIDER', 'MODEL'];
  let svg = `<svg viewBox="0 0 970 ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Jalur trafik ${esc(name)}">`;
  svg += headers.map((label, i) => `<text x="${columns[i]}" y="20" class="conn-col-head">${label}</text>`).join('');
  routes.forEach((route, i) => {
    const y = 32 + i * rowHeight;
    const hasPool = !!route.pool && route.pool !== '(tanpa pool)';
    const client = route.client === 'playground' ? 'Playground' : route.client;
    const nodes = [client, hasPool ? route.pool : '', name, route.model || 'Model tidak diketahui'];
    const stroke = route.errors ? 'var(--magenta)' : 'var(--cyan)';
    const edges = hasPool ? [[0, 1], [1, 2], [2, 3]] : [[0, 2], [2, 3]];
    svg += edges.map(([from, to]) => `<path d="M${columns[from] + width} ${y + 24} H${columns[to]}" stroke="${stroke}" fill="none"/><path d="M${columns[to] - 6} ${y + 20} l6 4 -6 4" stroke="${stroke}" fill="none"/>`).join('');
    svg += nodes.map((label, column) => label ? `<g>
      <rect x="${columns[column]}" y="${y}" width="${width}" height="48" rx="8" fill="var(--panel2)" stroke="${column === 2 ? stroke : 'var(--line-2)'}"/>
      <text x="${columns[column] + 10}" y="${y + 20}" class="conn-title">${esc(truncate(label, 23))}</text>
      ${column === 2 ? `<text x="${columns[column] + 10}" y="${y + 37}" class="conn-label">${fmtInt(route.requests)} panggilan · ${fmtInt(route.errors)} gagal</text>` : ''}
      <title>${esc(label)}</title>
    </g>` : '').join('');
  });
  el.innerHTML = svg + '</svg>';
  applyMapZoom();
}

$('mon-provider').addEventListener('change', renderProviderAnalytics);
$('conn-view').addEventListener('change', renderPoolConnections);
$('conn-provider').addEventListener('change', renderPoolConnections);

function renderPoolConnections(){
  const el = $('conn-diagram');
  const chipsEl = $('conn-pools');
  const metaEl = $('conn-meta');
  if(!el || !chipsEl || !metaEl) return;
  const providerMode = $('conn-view').value === 'provider';
  const select = $('conn-provider');
  select.hidden = !providerMode;
  chipsEl.hidden = providerMode;
  el.classList.toggle('provider-route-map', providerMode);
  el.classList.toggle('conn-map', providerMode);
  if(providerMode){
    renderProviderConnections(el, metaEl, select);
    return;
  }
  const pools = state.pools || [];
  if(!pools.length){
    chipsEl.innerHTML = '';
    metaEl.textContent = '';
    el.innerHTML = '<div class="empty"><div class="empty-ico" aria-hidden="true">' + svgIcon('empty') + '</div><p>Belum ada pool untuk ditampilkan.</p><span>Tambahkan model pool di tab Models &amp; Keys — routing map CLI → Pool → Model muncul di sini.</span></div>';
    return;
  }
  const stats = state.stats || {};
  const byModel = Array.isArray(stats.byModel) ? stats.byModel : [];
  const byClient = Array.isArray(stats.byClient) ? stats.byClient : [];
  const byPool = Array.isArray(stats.byPool) ? stats.byPool : [];
  const recent = Array.isArray(stats.recent) ? stats.recent : [];
  const now = Date.now();

  // Cocokkan stat byModel terhadap entri model pool — dua pass: id entri menang atas nama.
  const statFor = (poolName, m) => byModel.find(b => b.pool === poolName && b.model === m.id)
    || byModel.find(b => b.pool === poolName && b.model === m.model)
    || null;
  const isActive = (s) => !!(s && s.lastUsedAt && (now - s.lastUsedAt) <= CONN_ACTIVE_MS);

  // Pilihan pool default: yang modelnya paling baru dipakai; fallback pool pertama.
  if(!state.connPool || !pools.some(p => p.name === state.connPool)){
    let best = null;
    for(const b of byModel){
      if(!Number.isFinite(b.lastUsedAt) || !b.lastUsedAt) continue;
      if(!best || b.lastUsedAt > best.lastUsedAt) best = b;
    }
    state.connPool = best && pools.some(p => p.name === best.pool) ? best.pool : pools[0].name;
  }
  const sel = pools.find(p => p.name === state.connPool) || pools[0];
  const models = (sel.models && sel.models.length) ? sel.models : [{ id: sel.model || sel.name, model: sel.model || sel.name, baseURL: '' }];
  const brand = providerBrand(sel.baseURL, sel.source);
  const activeCount = models.filter(m => isActive(statFor(sel.name, m))).length;

  chipsEl.innerHTML = pools.map(p => {
    const n = (p.models && p.models.length) || 1;
    const on = p.name === sel.name;
    return `<button type="button" class="chip conn-chip" data-conn="${esc(p.name)}" aria-pressed="${on ? 'true' : 'false'}">${esc(truncate(p.name, 22))} · ${n}</button>`;
  }).join('');
  metaEl.textContent = `${models.length} model · ${activeCount} aktif (15 mnt)`;

  // ---------- Kolom kiri: CLI / Consumers ----------
  const CLIENT_META = {
    opencode:    { label: 'OpenCode',    glyph: 'OC', color: '#39ffcc' },
    kilo:        { label: 'Kilo CLI',     glyph: 'K',  color: '#ffc857' },
    'kilo-cli':  { label: 'Kilo CLI',     glyph: 'K',  color: '#ffc857' },
    'claude-code': { label: 'Claude Code', glyph: 'C', color: '#d97757' },
    claude:      { label: 'Claude Code',  glyph: 'C',  color: '#d97757' },
    cursor:      { label: 'Cursor',      glyph: '▸',  color: '#7c9cff' },
    vscode:      { label: 'VS Code',     glyph: 'V',  color: '#42a5f5' },
    default:     { label: 'Default / IDE', glyph: 'D', color: '#8b949e' }
  };
  const clientMeta = (id) => CLIENT_META[String(id || 'default').toLowerCase()] || { label: String(id || 'default'), glyph: String(id || '?').charAt(0).toUpperCase(), color: '#8b949e' };

  // Statistik client khusus pool terpilih dari event recent (30 terakhir).
  const poolRecent = recent.filter(e => (e.pool || '') === sel.name);
  const clientState = {};
  for(const e of poolRecent){
    const c = e.client || 'default';
    const cs = clientState[c] || (clientState[c] = { active: false, error: false, req: 0 });
    cs.req++;
    if(Number(e.time) && now - Number(e.time) <= CONN_ACTIVE_MS) cs.active = true;
    if(!e.ok || Number(e.failovers) > 0) cs.error = true;
  }
  // Hanya tampilkan CLI yang tersambung (target) atau benar-benar dipakai.
  // Padding CLI dikenal (claude/cursor/default, dll.) dihapus agar tidak otomatis muncul.
  const cliTargets = (state.cli && state.cli.targets) || {};
  const clientIds = [];
  // 1) CLI target yang tersambung (mis. kilo/opencode dengan connected=true).
  for(const id of CLI_TARGET_IDS){
    if(cliTargets[id] && cliTargets[id].connected && !clientIds.includes(id)) clientIds.push(id);
  }
  // 2) CLI yang punya riwayat pemakaian nyata (dari byClient).
  for(const c of byClient){
    if(c && c.client && !clientIds.includes(c.client)) clientIds.push(c.client);
  }
  const clients = clientIds.slice(0, 5).map(id => {
    const stat = byClient.find(c => c.client === id) || null;
    const local = clientState[id] || { active: false, error: false, req: 0 };
    return { id, meta: clientMeta(id), stat, local };
  });

  // Error per model pada pool terpilih (recent).
  const modelError = new Set();
  for(const e of poolRecent){
    if((!e.ok || Number(e.failovers) > 0) && e.model) modelError.add(e.model);
  }

  // ---------- Geometri 3 kolom ----------
  const W = 1060, rowH = 62, top = 52;
  const rows = Math.max(clients.length, models.length, 1);
  const H = top + rows * rowH + 24;
  const leftX = 16, leftW = 204;
  const centerX = 424, centerW = 212;
  const rightX = 836, rightW = 208;
  const centerCY = top + (rows * rowH) / 2;

  let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Routing map CLI ke pool ${esc(sel.name)} ke ${models.length} model">`;

  // Header kolom.
  const head = (x, w, txt, anchor) => `<text x="${x + (anchor === 'middle' ? w / 2 : 0)}" y="26" class="conn-col-head" text-anchor="${anchor || 'start'}">${txt}</text>`;
  svg += head(leftX, leftW, 'CLI / CONSUMERS');
  svg += head(centerX, centerW, 'ACTIVE PROXY POOL', 'middle');
  svg += head(rightX, rightW, 'UPSTREAM PROVIDERS / MODELS');

  // ---------- Garis CLI -> Pool ----------
  clients.forEach((c, i) => {
    const cy = top + i * rowH + rowH / 2;
    const x1 = leftX + leftW, y1 = cy, x2 = centerX, y2 = centerCY;
    const mx = (x1 + x2) / 2;
    const active = c.local.active;
    const bad = c.local.error;
    const stroke = bad ? 'var(--magenta)' : (active ? 'var(--cyan)' : 'var(--line)');
    const width = active || bad ? 2.2 : 1.4;
    const cls = (active || bad) ? 'conn-line-active flow-line' : '';
    const dash = (active || bad) ? ' stroke-dasharray="7 7"' : ' stroke-dasharray="3 5"';
    const op = active || bad ? 0.95 : 0.5;
    svg += `<path class="${cls}" d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" stroke="${stroke}" stroke-width="${width}" fill="none" opacity="${op}"${dash}/>`;
  });

  // ---------- Garis Pool -> Model ----------
  models.forEach((m, i) => {
    const cy = top + i * rowH + rowH / 2;
    const s = statFor(sel.name, m);
    const active = isActive(s);
    const used = !!(s && s.requests);
    const bad = modelError.has(m.id) || modelError.has(m.model);
    const stroke = bad ? 'var(--magenta)' : (active ? 'var(--cyan)' : (used ? 'var(--line-2)' : 'var(--line)'));
    const width = active || bad ? 2.4 : 1.6;
    const cls = (active || bad) ? 'conn-line-active flow-line' : '';
    const dash = (active || bad) ? ' stroke-dasharray="7 7"' : (used ? '' : ' stroke-dasharray="4 4"');
    const op = active || bad ? 1 : (used ? 0.8 : 0.55);
    const x1 = centerX + centerW, y1 = centerCY, x2 = rightX, y2 = cy;
    const mx = (x1 + x2) / 2;
    svg += `<path class="${cls}" d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" stroke="${stroke}" stroke-width="${width}" fill="none" opacity="${op}"${dash}/>`;
  });

  // ---------- Node CLI ----------
  clients.forEach((c, i) => {
    const cy = top + i * rowH + rowH / 2;
    const nodeH = 46;
    const reqText = c.stat ? `${fmtInt(c.stat.requests)} req` : (c.local.req ? `${c.local.req} req (pool)` : 'idle');
    const subColor = c.local.active ? 'var(--cyan)' : (c.local.error ? 'var(--magenta)' : 'var(--dim)');
    svg += `<g class="conn-node" data-conn-client="${esc(c.id)}">`;
    svg += `<rect x="${leftX}" y="${cy - nodeH / 2}" width="${leftW}" height="${nodeH}" rx="10" fill="var(--panel)" stroke="${c.local.active ? 'var(--cyan)' : (c.local.error ? 'var(--magenta)' : 'var(--line)')}" stroke-width="${c.local.active || c.local.error ? 1.6 : 1.1}"/>`;
    svg += `<circle cx="${leftX + 22}" cy="${cy}" r="12" fill="${c.meta.color}22" stroke="${c.meta.color}" stroke-width="1.4"/>`;
    svg += `<text x="${leftX + 22}" y="${cy + 4}" text-anchor="middle" font-family="var(--mono)" font-size="9.5" font-weight="700" fill="${c.meta.color}">${esc(c.meta.glyph)}</text>`;
    svg += `<text x="${leftX + 42}" y="${cy - 3}" class="conn-title">${esc(truncate(c.meta.label, 18))}</text>`;
    svg += `<text x="${leftX + 42}" y="${cy + 13}" class="conn-label" fill="${subColor}">${esc(reqText)}${c.local.error ? ' · error' : ''}</text>`;
    svg += `<title>${esc(c.meta.label)} — ${c.stat ? c.stat.requests + ' request total' : 'belum ada request'}${c.local.active ? ' · aktif ≤15 mnt' : ''}</title>`;
    svg += `</g>`;
  });

  // ---------- Node Pool (tengah) ----------
  const activeKeys = (sel.keys || []).filter(k => !k.cooldownUntil || k.cooldownUntil <= now).length;
  const totalKeys = (sel.keys || []).length;
  const cooling = totalKeys - activeKeys;
  const poolStat = byPool.find(p => p.pool === sel.name);
  const poolReq = poolStat ? poolStat.requests : poolRecent.length;
  const centerStroke = cooling > 0 ? 'var(--amber)' : 'var(--cyan)';
  svg += `<g class="conn-node" data-conn-pool="${esc(sel.name)}">`;
  svg += `<rect x="${centerX}" y="${centerCY - 40}" width="${centerW}" height="80" rx="14" fill="var(--panel2)" stroke="${centerStroke}" stroke-width="1.8"/>`;
  svg += brandLogo(brand, centerX + 14, centerCY - 13, 26);
  svg += `<text x="${centerX + 48}" y="${centerCY - 8}" class="conn-title" style="font-size:13px">${esc(truncate(sel.name, 15))}</text>`;
  svg += `<text x="${centerX + 48}" y="${centerCY + 9}" class="conn-label">${esc(truncate(brand.name, 15))} · ${models.length} model</text>`;
  svg += `<text x="${centerX + 14}" y="${centerCY + 28}" class="conn-label" fill="${cooling > 0 ? 'var(--amber)' : 'var(--cyan)'}">${activeKeys}/${totalKeys} key aktif · ${fmtInt(poolReq)} req</text>`;
  svg += `<title>Pool ${esc(sel.name)} — ${activeKeys}/${totalKeys} key aktif, ${poolReq} request${cooling ? ', ' + cooling + ' cooldown' : ''}</title>`;
  svg += `</g>`;

  // ---------- Node Model (kanan) ----------
  models.forEach((m, i) => {
    const cy = top + i * rowH + rowH / 2;
    const s = statFor(sel.name, m);
    const active = isActive(s);
    const bad = modelError.has(m.id) || modelError.has(m.model);
    const mb = providerBrand(m.baseURL || sel.baseURL, m.source || sel.source);
    const stroke = bad ? 'var(--magenta)' : (active ? 'var(--cyan)' : 'var(--line)');
    svg += `<g class="conn-node conn-model-node" data-conn-model="${esc(m.id)}">`;
    svg += `<rect x="${rightX}" y="${cy - 22}" width="${rightW}" height="44" rx="10" fill="var(--panel)" stroke="${stroke}" stroke-width="${active || bad ? 1.8 : 1.2}"/>`;
    svg += brandLogo(mb, rightX + 10, cy - 9, 18);
    svg += `<text x="${rightX + 36}" y="${cy - 4}" class="conn-title">${esc(truncate(m.id, 21))}</text>`;
    const statText = s && s.requests ? `${fmtInt(s.requests)} req · ${fmtNum(s.total_tokens)} tok` : 'belum dipakai';
    svg += `<text x="${rightX + 36}" y="${cy + 12}" class="conn-label"${active ? ' fill="var(--cyan)"' : (bad ? ' fill="var(--magenta)"' : '')}>${esc(statText)}${bad ? ' · error' : ''}</text>`;
    svg += `<title>${esc(m.id)}${s && s.requests ? ` — ${s.requests} request, ${fmtNum(s.total_tokens)} token${active ? ' (aktif ≤15 mnt)' : ''}` : ' — belum ada pemakaian'}</title>`;
    svg += `</g>`;
  });

  svg += '</svg>';
  el.innerHTML = `<div class="conn-map">${svg}</div>`;
  if(typeof applyMapZoom === 'function') applyMapZoom();
}

/* ---------- wire up + boot ---------- */
$('provider-form').addEventListener('submit', addProvider);
function syncPoolTypeHint(){
  const sel = $('pool-type');
  if(!sel) return;
  const cfg = $('pool-split-cfg');
  const hint = $('pool-type-hint');
  const keysHint = $('pool-keys-hint');
  const apply = () => {
    const t = sel.value;
    if(cfg) cfg.hidden = t !== 'split';
    if(hint) hint.innerHTML = t === 'split'
      ? 'Pool <strong>Split</strong>: planner memecah tugas &rarr; worker paralel &rarr; merge.'
      : (t === 'mix' ? 'Pool <strong>Mix</strong>: tiap baris key = satu model, beban dibagi round-robin. Base URL pool opsional bila tiap baris punya baseURL.' : 'Pool <strong>Single</strong>: satu model, beberapa API key dirotasi round-robin.');
    if(keysHint) keysHint.textContent = t === 'split'
      ? 'satu baris = satu worker (apiKey, atau model | baseURL | apiKey)'
      : (t === 'mix' ? 'satu baris = satu model: model | baseURL | apiKey' : 'satu per baris');
    const urlField = $('pool-url') && $('pool-url').closest('.field');
    const urlHint = urlField && urlField.querySelector('.hint');
    if(urlHint) urlHint.textContent = t === 'mix' ? 'opsional · isi bila tidak per baris key' : 'tanpa /chat/completions';
  };
  sel.addEventListener('change', apply);
  apply();
}
$('pool-form').addEventListener('submit', addPool);
$('pool-models-add').addEventListener('click', addModelRow);
$('pool-models-rows').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act="remove-model"]');
  if(btn) btn.closest('.model-row').remove();
});
$('conn-pools').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-conn]');
  if(!btn) return;
  state.connPool = btn.dataset.conn;
  renderPoolConnections();
});
syncPoolTypeHint();
$('prov-key-see').addEventListener('click', () => toggleInputType('prov-key', 'prov-key-see'));

/* ---------- export / import pools ---------- */
async function exportPools(){
  try{
    const data = await apiFetch('/api/export');
    const count = Object.keys(data.pools || {}).length;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    const stamp = String(d.getFullYear()) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    a.href = url;
    a.download = 'kykloo-pools-' + stamp + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('Export ' + count + ' model pool — kykloo-pools-' + stamp + '.json terunduh.', 'ok');
  }catch(err){
    toast('Gagal export pool: ' + err.message, 'error');
  }
}
async function importPoolsFile(file){
  if(!file) return;
  try{
    const text = await file.text();
    let body;
    try{ body = JSON.parse(text); }catch(e){ throw new Error('file bukan JSON yang valid'); }
    const r = await apiFetch('/api/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const parts = [];
    if(r.added && r.added.length) parts.push(r.added.length + ' baru');
    if(r.updated && r.updated.length) parts.push(r.updated.length + ' diperbarui');
    if(r.invalid && r.invalid.length) parts.push(r.invalid.length + ' dilewati');
    let msg = 'Import selesai' + (parts.length ? ': ' + parts.join(', ') : ' — tidak ada pool yang bisa diambil dari file ini.');
    if(r.invalid && r.invalid.length){
      msg += ' (' + r.invalid.slice(0, 3).map(x => x.name + ': ' + x.reason).join('; ') + (r.invalid.length > 3 ? '; …' : '') + ')';
    }
    toast(msg, r.invalid && r.invalid.length ? 'error' : 'ok');
    await loadPools('pools-heading');
  }catch(err){
    toast('Gagal import: ' + (err && err.message ? err.message : 'kesalahan tidak dikenal'), 'error');
  }
}
$('pool-search').addEventListener('input', (e) => { state.poolQuery = e.target.value; renderPools(); });
$('btn-export-pools').addEventListener('click', () => { exportPools(); });
$('btn-import-pools').addEventListener('click', () => { $('pool-import-file').click(); });
$('pool-import-file').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  importPoolsFile(f);
});
document.addEventListener('visibilitychange', () => {
  if(document.hidden) return;
  Promise.resolve(loadProviders()).catch(() => {});
  Promise.resolve(loadPools()).catch(() => {});
  if(state.tab === 'monitor') Promise.resolve(loadMonitoring(false)).catch(() => {});
});

(function boot(){
  const hash = (location.hash || '').replace('#', '');
  let saved = '';
  try{ saved = localStorage.getItem('kykloo-tab') || ''; }catch(e){}
  const validTabs = ['pools', 'cli', 'monitor', 'playground', 'settings'];
  const tab = validTabs.includes(hash) ? hash : (validTabs.includes(saved) ? saved : 'pools');
  activateTab(tab, { updateHash: false, load: false });
  setDrawerCollapsed('provider', true);
  setDrawerCollapsed('pool', true);
  Promise.all([loadProviders(), loadPools(), loadCli(), refreshMonitorBadge(), loadQuickConnect(), checkAuthGate()]);
  if(tab === 'monitor') loadMonitoring(false);
})();

/* ============================================================
   MODUL TAMBAHAN — layout sidebar, Settings, Model Selector, zoom
   ============================================================ */

/* ---------- Settings: token default ---------- */
function renderSettingsToken(){
  const el = $('settings-cli-token');
  if(!el) return;
  const t = state.cli ? (state.cli.token || '') : '';
  el.textContent = state.revealToken ? t : maskToken(t);
  el.title = state.revealToken ? t : 'token disembunyikan';
  const see = $('settings-token-see');
  if(see) see.textContent = state.revealToken ? 'Tutup' : 'Lihat';
}
(function wireSettings(){
  const see = $('settings-token-see');
  if(see) see.addEventListener('click', () => { state.revealToken = !state.revealToken; renderCli(); });
  const rot = $('settings-token-rotate');
  if(rot) rot.addEventListener('click', () => rotateToken('default'));
})();
function updateSettingsAuthStatus(){
  const el = $('settings-auth-status');
  if(!el) return;
  if(state.authConfigured){ el.textContent = 'Password dashboard aktif'; el.className = 'chip ok'; }
  else { el.textContent = 'Belum diset (first-run)'; el.className = 'chip warn'; }
}

/* ---------- Topbar refresh ---------- */
(function wireTopbarRefresh(){
  const b = $('topbar-refresh');
  if(!b) return;
  b.addEventListener('click', () => {
    if(state.tab === 'pools'){ loadProviders(); loadPools(); }
    else if(state.tab === 'cli'){ loadCli(); }
    else if(state.tab === 'monitor'){ loadMonitoring(false); }
    else if(state.tab === 'playground'){ initPlayground(); }
    else if(state.tab === 'settings'){ loadCliInfo(); }
  });
})();

/* ---------- Model Selector & Pool Switcher (split workspace) ---------- */
let msProvider = 'all';
let msQuery = '';
function msProviderName(p){
  try{ return (providerBrand(p.baseURL, p.source) || {}).name || 'Lainnya'; }
  catch(e){ return 'Lainnya'; }
}
function msPoolModels(p){
  return (p.models && p.models.length) ? p.models : [{ id: p.model || p.name }];
}
function renderProviderPills(){
  const wrap = $('provider-pills');
  if(!wrap) return;
  const names = new Set();
  (state.pools || []).forEach(p => names.add(msProviderName(p)));
  const all = ['All'].concat(Array.from(names).sort());
  wrap.innerHTML = all.map(n => {
    const val = n === 'All' ? 'all' : n;
    const on = msProvider === val;
    return `<button type="button" class="chip conn-chip" data-ms-provider="${esc(val)}" aria-pressed="${on ? 'true' : 'false'}">${esc(n)}</button>`;
  }).join('');
  wrap.querySelectorAll('[data-ms-provider]').forEach(btn => {
    btn.addEventListener('click', () => {
      msProvider = btn.dataset.msProvider;
      renderProviderPills();
      renderModelSelectorList();
    });
  });
}
function renderModelSelectorList(){
  const el = $('model-selector-list');
  if(!el) return;
  const q = msQuery.trim().toLowerCase();
  const now = Date.now();
  const items = [];
  (state.pools || []).forEach(p => {
    const prov = msProviderName(p);
    if(msProvider !== 'all' && prov !== msProvider) return;
    msPoolModels(p).forEach(m => {
      const mid = m.id || m.model || p.name;
      if(q){
        const hay = [p.name, mid, prov, p.type, p.source].join(' ').toLowerCase();
        if(!hay.includes(q)) return;
      }
      const keys = p.keys || [];
      const active = keys.filter(k => !k.cooldownUntil || k.cooldownUntil <= now).length;
      items.push({ p, mid, active, total: keys.length, healthy: keys.length > 0 && active === keys.length });
    });
  });
  if(!items.length){
    el.innerHTML = '<div class="mon-note">Tidak ada model yang cocok. Tambah pool di tab Models &amp; Keys.</div>';
    return;
  }
  const shown = items.slice(0, 30);
  el.innerHTML = shown.map((it, idx) => `
    <div class="mini-row" data-ms-idx="${idx}">
      <div class="mini-main">
        <div class="mini-title">${esc(it.mid)} <span class="chip">${esc(it.p.name)}</span></div>
        <div class="mini-sub">${esc(msProviderName(it.p))} · ${esc(it.p.type || 'single')} · ${it.active}/${it.total} key aktif</div>
      </div>
      <div class="mini-side">
        <span class="chip ${it.healthy ? 'ok' : (it.total ? 'warn' : 'err')}">${it.total ? (it.healthy ? 'sehat' : it.active + '/' + it.total) : 'no-key'}</span>
        <button type="button" class="btn sm ghost" data-ms-test="${esc(it.p.name)}">Test</button>
        <button type="button" class="btn sm primary" data-ms-switch="${esc(it.p.name)}" data-ms-model="${esc(it.mid)}">Switch</button>
      </div>
    </div>`).join('');
  el.querySelectorAll('[data-ms-test]').forEach(b => b.addEventListener('click', (e) => {
    e.stopPropagation();
    msTestPool(b.dataset.msTest, b);
  }));
  el.querySelectorAll('[data-ms-switch]').forEach(b => b.addEventListener('click', (e) => {
    e.stopPropagation();
    msSwitch(b.dataset.msSwitch, b.dataset.msModel);
  }));
}
async function msTestPool(name, btn){
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = '…';
  try{
    const d = await apiFetch('/api/pools/' + encodeURIComponent(name) + '/test', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    const okN = (d.results || []).filter(r => r.ok).length;
    toast(`Test ${name}: ${okN}/${(d.results || []).length} key aktif.`, okN ? 'ok' : 'error');
    if(d.pool) state.pools = state.pools.map(x => x.name === name ? d.pool : x);
    renderModelSelectorList();
  }catch(err){
    toast('Test gagal: ' + err.message, 'error');
  }finally{
    btn.disabled = false; btn.textContent = old;
  }
}
function msSwitch(poolName, modelId){
  // Switch = arahkan Playground ke pool/model ini lalu pindah tab.
  const sel = $('pg-model');
  const value = modelId && modelId !== poolName ? poolName + ':' + modelId : poolName;
  $('pg-target').value = 'pool';
  pgSwitchTarget();
  if(sel){
    pgModelOptions();
    if(Array.from(sel.options).some(o => o.value === value)) sel.value = value;
    else if(Array.from(sel.options).some(o => o.value === poolName)) sel.value = poolName;
    pgPoolModel = sel.value;
  }
  activateTab('playground');
  toast('Model dipilih di Playground: ' + value, 'ok');
}
(function wireModelSelector(){
  const s = $('model-selector-search');
  if(s) s.addEventListener('input', (e) => { msQuery = e.target.value || ''; renderModelSelectorList(); });
  const t = $('model-test-btn');
  if(t) t.addEventListener('click', () => {
    const first = document.querySelector('#model-selector-list [data-ms-test]');
    if(first) first.click(); else toast('Tidak ada model untuk dites.', 'error');
  });
  const sw = $('model-switch-btn');
  if(sw) sw.addEventListener('click', () => {
    const first = document.querySelector('#model-selector-list [data-ms-switch]');
    if(first) first.click(); else toast('Tidak ada model untuk dipilih.', 'error');
  });
})();
// Re-render selector hanya saat signature pool berubah (tidak merusak fokus search).
// null = belum pernah render (sig pool kosong pun tetap render sekali).
let msSig = null;
setInterval(() => {
  if(state.tab !== 'monitor') return;
  const sig = (state.pools || []).map(p => p.name + ':' + (p.keys || []).map(k => (k.cooldownUntil || 0)).join(',')).join('|');
  if(sig !== msSig){ msSig = sig; renderProviderPills(); renderModelSelectorList(); }
}, 2500);

/* ---------- Routing map: zoom (+, -, Fit) ---------- */
let mapZoom = 1;
function applyMapZoom(){
  const svg = document.querySelector('#conn-diagram svg');
  if(svg) svg.style.minWidth = Math.round(720 * mapZoom) + 'px';
}
(function wireZoom(){
  const zin = $('zoom-in'), zout = $('zoom-out'), zfit = $('zoom-fit');
  if(zin) zin.addEventListener('click', () => { mapZoom = Math.min(2.4, mapZoom + 0.15); applyMapZoom(); });
  if(zout) zout.addEventListener('click', () => { mapZoom = Math.max(0.5, mapZoom - 0.15); applyMapZoom(); });
  if(zfit) zfit.addEventListener('click', () => {
    mapZoom = 1;
    const svg = document.querySelector('#conn-diagram svg');
    if(svg) svg.style.minWidth = '';
  });
})();

/* ---------- Topbar ringkasan: CLI connected · avg latency · error rate ---------- */
function renderTopbarStats(){
  const el = $('topbar-stats');
  if(!el) return;
  const chips = [];
  // CLI terhubung (Kilo + OpenCode) dari state.cli.
  let connected = 0, totalCli = 2;
  const targets = state.cli && state.cli.targets;
  if(targets){
    for(const id of CLI_TARGET_IDS){ if(targets[id] && targets[id].connected) connected++; }
  }
  chips.push(`<span class="topbar-stat ${connected ? 'good' : ''}" title="CLI (Kilo/OpenCode) terhubung"><span>🔌</span><b>${connected}/${totalCli}</b> CLI</span>`);
  const t = state.stats && state.stats.totals;
  if(t){
    const errRate = Number(t.error_rate) || 0;
    const errCls = errRate > 10 ? 'bad' : (errRate > 0 ? 'warn' : 'good');
    chips.push(`<span class="topbar-stat" title="Rata-rata latensi request"><span>⚡</span><b>${fmtMs(t.avg_latency_ms)}</b></span>`);
    chips.push(`<span class="topbar-stat ${errCls}" title="Tingkat error pada rentang aktif"><span>⚠</span><b>${errRate.toFixed(1)}%</b> error</span>`);
    chips.push(`<span class="topbar-stat" title="Total request rentang ini"><span>∑</span><b>${fmtInt(t.requests)}</b> req</span>`);
  }
  el.innerHTML = chips.join('');
}
setInterval(renderTopbarStats, 2500);
renderTopbarStats();

/* ============================================================
   MODUL UPDATE APLIKASI (GitHub Releases)
   ============================================================ */
const UPDATE_PROGRESS = { idle: 0, downloading: 15, extracting: 42, applying: 68, restarting: 88, done: 100, error: 100 };
function updateVersionText(v){
  return 'v' + String(v == null ? '' : v).replace(/^v/i, '');
}
function updateSameVersion(a, b){
  return String(a == null ? '' : a).replace(/^v/i, '') === String(b == null ? '' : b).replace(/^v/i, '');
}
function getSkippedUpdate(){
  try{ return localStorage.getItem('kykloo-skip-update') || ''; }catch(e){ return ''; }
}
function setSkippedUpdate(v){
  try{
    if(v) localStorage.setItem('kykloo-skip-update', String(v).replace(/^v/i, ''));
    else localStorage.removeItem('kykloo-skip-update');
  }catch(e){}
}
function isUpdateRunningStatus(status){
  return ['downloading', 'extracting', 'applying', 'restarting'].includes(status);
}

function renderUpdateSettings(s){
  s = s || {};
  const cur = $('settings-update-current');
  const lat = $('settings-update-latest');
  const st = $('settings-update-status');
  if(cur) cur.textContent = s.currentVersion ? updateVersionText(s.currentVersion) : 'v…';
  if(lat) lat.textContent = s.checking ? 'memeriksa…' : (s.latestVersion ? updateVersionText(s.latestVersion) : '—');
  if(st){
    let text = 'Belum dicek';
    let cls = 'dim';
    if(!s.enabled){ text = 'Pengecekan dinonaktifkan (UPDATE_CHECK_ENABLED=false)'; cls = 'dim'; }
    else if(s.checking){ text = 'Memeriksa rilis terbaru…'; cls = 'dim'; }
    else if(s.updateAvailable && s.release){
      text = 'Pembaruan tersedia' + (s.checkedAt ? ' · dicek ' + relTime(new Date(s.checkedAt).getTime()) : '');
      cls = '';
    } else if(s.latestVersion){
      text = 'Sudah versi terbaru' + (s.checkedAt ? ' · dicek ' + relTime(new Date(s.checkedAt).getTime()) : '');
      cls = 'dim';
    } else if(s.error){ text = 'Gagal cek: ' + s.error; cls = 'err'; }
    st.textContent = text;
    st.className = cls;
    st.title = s.error || text;
  }
  const chk = $('settings-update-check');
  if(chk){
    chk.disabled = !!s.checking || !s.enabled || state.updateApplying;
    chk.textContent = s.checking ? 'Memeriksa…' : 'Cek Sekarang';
  }
  const applyBtn = $('settings-update-apply');
  if(applyBtn){
    const hasUpdate = !!(s.updateAvailable && s.release);
    applyBtn.hidden = !hasUpdate;
    applyBtn.disabled = !!state.updateApplying || !s.enabled || !!s.checking;
    if(s.latestVersion) applyBtn.textContent = 'Update ke ' + updateVersionText(s.latestVersion);
  }
  const rel = $('settings-update-release');
  if(rel){
    const url = s.release && s.release.url;
    if(url && (s.updateAvailable || s.latestVersion)){ rel.href = url; rel.hidden = false; }
    else rel.hidden = true;
  }
}

function renderUpdateUI(st){
  const s = st || state.update || {};
  const available = !!(s.updateAvailable && s.release && s.latestVersion);
  // Versi aktual dari server di sidebar.
  const verEl = $('sidebar-ver');
  if(verEl){
    const cur = s.currentVersion ? updateVersionText(s.currentVersion) : 'v…';
    verEl.textContent = cur + (available ? ' ↑' : '');
    verEl.classList.toggle('has-update', available);
    verEl.title = available
      ? 'Versi terpasang ' + cur + ' — pembaruan ' + updateVersionText(s.latestVersion) + ' tersedia'
      : 'Versi terpasang ' + cur;
  }
  // Banner: disembunyikan per versi saat user memilih "Nanti".
  const banner = $('update-banner');
  if(banner){
    const skipped = available && updateSameVersion(getSkippedUpdate(), s.latestVersion);
    const running = !!(s.apply && isUpdateRunningStatus(s.apply.status));
    const show = available && !skipped && !state.updateApplying && !running;
    banner.hidden = !show;
    if(show){
      const vEl = $('update-banner-version');
      if(vEl) vEl.textContent = updateVersionText(s.latestVersion);
      const sub = $('update-banner-sub');
      if(sub){
        let txt = 'Terpasang ' + updateVersionText(s.currentVersion || '?');
        if(s.release && s.release.publishedAt) txt += ' · rilis ' + String(s.release.publishedAt).slice(0, 10);
        txt += ' · data konfigurasi Anda tetap aman.';
        sub.textContent = txt;
      }
      const now = $('update-banner-now');
      if(now){ now.disabled = false; now.textContent = 'Update ke ' + updateVersionText(s.latestVersion); }
      const later = $('update-banner-later');
      if(later) later.disabled = false;
      const rel = $('update-banner-release');
      if(rel){
        if(s.release && s.release.url){ rel.href = s.release.url; rel.hidden = false; }
        else rel.hidden = true;
      }
    }
  }
  renderUpdateSettings(s);
}

function setUpdateDialog(status, message, showActions){
  const dlg = $('update-dialog');
  if(!dlg) return;
  const title = $('update-dialog-title');
  const msg = $('update-dialog-msg');
  const bar = $('update-progress-bar');
  const prog = $('update-progress');
  const icon = $('update-dialog-icon');
  const actions = $('update-dialog-actions');
  const retry = $('update-dialog-retry');
  const note = dlg.querySelector('.update-dialog-note');
  const isError = status === 'error';
  const running = isUpdateRunningStatus(status);
  dlg.classList.toggle('is-error', isError);
  if(title) title.textContent = isError ? 'Update gagal' : (status === 'restarting' ? 'Memulai ulang server' : (status === 'done' ? 'Update selesai' : 'Memperbarui Kyklóo'));
  if(msg) msg.textContent = message || '';
  const pct = UPDATE_PROGRESS[status] === undefined ? 0 : UPDATE_PROGRESS[status];
  if(bar) bar.style.width = pct + '%';
  if(prog) prog.setAttribute('aria-valuenow', String(pct));
  if(icon){
    icon.textContent = isError ? '!' : (status === 'done' ? '✓' : '↑');
    icon.classList.toggle('spin', running);
  }
  if(actions) actions.hidden = !showActions;
  if(retry){
    const canRetry = isError && !!(state.update && state.update.updateAvailable && state.update.release);
    retry.hidden = !canRetry;
  }
  if(note) note.hidden = isError;
}

function openUpdateDialog(){
  const dlg = $('update-dialog');
  if(dlg && !dlg.open){
    try{ dlg.showModal(); }catch(e){ dlg.setAttribute('open', ''); }
  }
}

function startUpdateRestartWatch(target){
  if(!target || state.updateRestartTimer) return;
  const targetV = String(target).replace(/^v/i, '');
  state.updateRestartTries = 0;
  state.updateRestartTimer = setInterval(async () => {
    state.updateRestartTries++;
    if(state.updateRestartTries > 60){
      clearInterval(state.updateRestartTimer);
      state.updateRestartTimer = null;
      state.updateApplying = false;
      setUpdateDialog('error', 'Server belum kembali dengan versi baru setelah 60 detik. Coba muat ulang halaman atau cek kykloo.log.', true);
      renderUpdateUI(state.update);
      return;
    }
    try{
      const res = await fetch('/health', { cache: 'no-store' });
      let d = null;
      try{ d = await res.json(); }catch(e){ /* bukan JSON */ }
      if(d && d.version && updateSameVersion(d.version, targetV)){
        clearInterval(state.updateRestartTimer);
        state.updateRestartTimer = null;
        state.updateApplying = false;
        setUpdateDialog('done', 'Update ke ' + updateVersionText(targetV) + ' berhasil. Memuat ulang dashboard…', false);
        toast('Update ke ' + updateVersionText(targetV) + ' berhasil.', 'ok');
        setTimeout(() => { try{ window.location.reload(); }catch(e){} }, 900);
      }
    }catch(e){ /* server sedang restart */ }
  }, 1000);
}

function handleUpdateApplyState(apply){
  if(!apply || apply.status === 'idle') return;
  const dlg = $('update-dialog');
  if(isUpdateRunningStatus(apply.status)){
    state.updateApplying = true;
    state.updateDialogErrorShown = false;
    openUpdateDialog();
    setUpdateDialog(apply.status, apply.message || 'Memproses pembaruan…', false);
    if(apply.status === 'restarting') startUpdateRestartWatch(apply.version);
    return;
  }
  if(apply.status === 'done'){
    state.updateApplying = true;
    openUpdateDialog();
    setUpdateDialog('done', apply.message || 'Update selesai. Memuat ulang dashboard…', false);
    startUpdateRestartWatch(apply.version);
    return;
  }
  if(apply.status === 'error'){
    state.updateApplying = false;
    if(!state.updateDialogErrorShown){
      state.updateDialogErrorShown = true;
      openUpdateDialog();
      setUpdateDialog('error', apply.error || apply.message || 'Update gagal.', true);
    }
    renderUpdateUI(state.update);
    if(dlg && !dlg.open) openUpdateDialog();
  }
}

function handleUpdateState(st){
  if(!st) return;
  state.update = st;
  if(st.apply && st.apply.status === 'error' && state.updateApplying) state.updateApplying = false;
  renderUpdateUI(st);
  handleUpdateApplyState(st.apply);
}

async function requestUpdateApply(version){
  if(state.updateApplying) return;
  const target = version || (state.update && state.update.latestVersion);
  if(!target) return;
  state.updateApplying = true;
  state.updateDialogErrorShown = false;
  setSkippedUpdate('');
  renderUpdateUI(state.update || {});
  openUpdateDialog();
  setUpdateDialog('downloading', 'Mengirim permintaan update ke server…', false);
  const bar = $('update-progress-bar');
  if(bar) bar.style.width = '5%';
  try{
    const d = await apiFetch('/api/update/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: target })
    });
    if(d && d.apply) handleUpdateApplyState(d.apply);
  }catch(e){
    state.updateApplying = false;
    state.updateDialogErrorShown = true;
    openUpdateDialog();
    setUpdateDialog('error', e.message || 'Permintaan update gagal.', true);
    renderUpdateUI(state.update);
    toast('Update gagal: ' + (e.message || e), 'error');
  }
}

async function checkUpdateNow(){
  const btn = $('settings-update-check');
  if(btn){ btn.disabled = true; btn.textContent = 'Memeriksa…'; }
  const prev = state.update || {};
  if(prev.currentVersion) renderUpdateUI(Object.assign({}, prev, { checking: true }));
  try{
    const st = await apiFetch('/api/update/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    if(st && st.updateAvailable) setSkippedUpdate('');
    handleUpdateState(st);
    if(st && st.updateAvailable) toast('Pembaruan ' + updateVersionText(st.latestVersion) + ' tersedia.', 'ok');
    else if(st && st.error) toast('Cek update gagal: ' + st.error, 'error');
    else toast('Kyklóo sudah versi terbaru.', 'ok');
  }catch(e){
    toast('Cek update gagal: ' + (e.message || e), 'error');
    renderUpdateUI(state.update);
  }finally{
    renderUpdateSettings(state.update || {});
  }
}

function wireUpdateListeners(){
  const now = $('update-banner-now');
  if(now) now.addEventListener('click', () => {
    const v = state.update && state.update.latestVersion;
    if(v) requestUpdateApply(v);
  });
  const later = $('update-banner-later');
  if(later) later.addEventListener('click', () => {
    const v = state.update && state.update.latestVersion;
    if(!v) return;
    setSkippedUpdate(v);
    renderUpdateUI(state.update);
    toast('Notifikasi update v' + String(v).replace(/^v/i, '') + ' disembunyikan. Anda bisa update lewat Settings.', 'ok');
  });
  const chk = $('settings-update-check');
  if(chk) chk.addEventListener('click', checkUpdateNow);
  const applyBtn = $('settings-update-apply');
  if(applyBtn) applyBtn.addEventListener('click', () => {
    const v = state.update && state.update.latestVersion;
    if(v) requestUpdateApply(v);
  });
  const dlg = $('update-dialog');
  if(dlg){
    dlg.addEventListener('cancel', (e) => {
      if(state.updateApplying) e.preventDefault();
    });
  }
  const closeBtn = $('update-dialog-close');
  if(closeBtn) closeBtn.addEventListener('click', () => {
    if(state.updateApplying) return;
    const d = $('update-dialog');
    if(d && d.open) d.close();
  });
  const retry = $('update-dialog-retry');
  if(retry) retry.addEventListener('click', () => {
    const v = state.update && state.update.latestVersion;
    if(v) requestUpdateApply(v);
  });
}

async function pollUpdateState(showErrors){
  if(state.updateApplying) return;
  try{
    const st = await apiFetch('/api/update');
    if(st && st.currentVersion) handleUpdateState(st);
  }catch(e){
    if(showErrors) toast('Gagal memuat status update: ' + (e.message || e), 'error');
  }
}

function startUpdateFallbackPolling(){
  if(state.updateFallbackTimer) return;
  pollUpdateState(false);
  state.updateFallbackTimer = setInterval(() => { pollUpdateState(false); }, 20000);
}

function connectUpdateEvents(){
  if(state.updateSse || typeof EventSource === 'undefined'){
    if(typeof EventSource === 'undefined') startUpdateFallbackPolling();
    return;
  }
  try{
    const es = new EventSource('/api/update/events');
    state.updateSse = es;
    let errors = 0;
    es.onopen = () => { errors = 0; };
    es.addEventListener('update', (ev) => {
      try{
        const st = JSON.parse(ev.data);
        if(st && st.currentVersion) handleUpdateState(st);
      }catch(e){ /* payload tidak valid */ }
    });
    es.onerror = () => {
      errors++;
      if(es.readyState === 2 || errors >= 2) startUpdateFallbackPolling();
    };
  }catch(e){
    startUpdateFallbackPolling();
  }
}

async function initUpdateUI(){
  wireUpdateListeners();
  await pollUpdateState(false);
  connectUpdateEvents();
  if(state.updatePollTimer) clearInterval(state.updatePollTimer);
  // Polling ringan sebagai cadangan jaring-jaring SSE.
  state.updatePollTimer = setInterval(() => { pollUpdateState(false); }, 120000);
}
initUpdateUI();
