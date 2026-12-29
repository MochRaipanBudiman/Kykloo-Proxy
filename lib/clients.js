// lib/clients.js — registry CLI/AI agent + scanner deteksi otomatis.
// Deteksi: binary di PATH & folder umum, file config, config dir, shell rc, env proses, dan router lokal.
// Hanya OpenCode dan Kilo CLI yang punya format config tepercaya untuk auto-write (supportsConnect).
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROUTER_PROVIDER_ID = 'kykloo-router';
const ROUTER_ENTRY_NAME = 'Kyklóo Router';
const ROUTER_NPM = '@ai-sdk/openai-compatible';
const PROBE_TIMEOUT_MS = 350;
const EXTRA_BIN_DIRS = ['.local/bin', '.bun/bin', '.npm-global/bin', 'go/bin', '.cargo/bin', '.deno/bin'];
const MAX_READ_BYTES = 256 * 1024;
const MAX_RC_FILES = 8;
const WIN_BIN_EXTS = ['', '.exe', '.cmd', '.bat'];

function xdgConfigDir(env = process.env) {
  if (env.XDG_CONFIG_HOME) return env.XDG_CONFIG_HOME;
  if (process.platform === 'win32' && env.APPDATA) return env.APPDATA;
  return path.join(env.HOME || os.homedir(), '.config');
}

function opencodeConfigPath(env = process.env) {
  if (env.OPENCODE_CONFIG) return path.resolve(env.OPENCODE_CONFIG);
  return path.join(xdgConfigDir(env), 'opencode', 'opencode.json');
}

function kiloConfigPath(env = process.env) {
  if (env.KILO_CONFIG) return path.resolve(env.KILO_CONFIG);
  const dir = path.join(xdgConfigDir(env), 'kilo');
  const primary = path.join(dir, 'kilo.json');
  const legacy = path.join(dir, 'opencode.json');
  if (fs.existsSync(primary)) return primary;
  if (fs.existsSync(legacy)) return legacy;
  return primary;
}

// Registry statis. configCandidates/configDirs menerima { env, home, xdg } dan mengembalikan path absolut.
const CLIENTS = [
  {
    id: 'opencode', label: 'OpenCode', kind: 'cli', supportsConnect: true, configFormat: 'json',
    binaries: ['opencode'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: ({ env }) => [opencodeConfigPath(env)],
    configDirs: ({ xdg }) => [path.join(xdg, 'opencode')],
    modelSource: true, defaultBaseURL: '',
    defaultModels: ['qwen3-coder', 'deepseek-chat'],
    note: 'Auto-connect lewat provider kykloo-router.'
  },
  {
    id: 'kilo', label: 'Kilo CLI', kind: 'cli', supportsConnect: true, configFormat: 'json',
    binaries: ['kilo'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: ({ env, xdg }) => [
      env.KILO_CONFIG ? path.resolve(env.KILO_CONFIG) : null,
      path.join(xdg, 'kilo', 'kilo.json'),
      path.join(xdg, 'kilo', 'opencode.json')
    ].filter(Boolean),
    configDirs: ({ xdg }) => [path.join(xdg, 'kilo')],
    modelSource: true, defaultBaseURL: '',
    defaultModels: ['qwen3-coder', 'deepseek-chat'],
    note: 'Auto-connect lewat provider kykloo-router.'
  },
  {
    id: 'kilocode', label: 'Kilo Code', kind: 'cli', supportsConnect: false, configFormat: null,
    binaries: ['kilocode'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: () => [],
    configDirs: ({ xdg }) => [path.join(xdg, 'kilocode')],
    modelSource: true, defaultBaseURL: '',
    defaultModels: ['qwen3-coder', 'claude-sonnet'],
    note: 'Pakai snippet JSON/env — format config tidak ditulis otomatis.'
  },
  {
    id: 'larpcode', label: 'Larpcode', kind: 'cli', supportsConnect: false, configFormat: null,
    binaries: ['larpcode'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: () => [],
    configDirs: ({ xdg }) => [path.join(xdg, 'larpcode')],
    modelSource: true, defaultBaseURL: '',
    defaultModels: ['deepseek-chat', 'gpt-4o'],
    note: 'Pakai snippet env — deteksi lewat folder config & PATH.'
  },
  {
    id: 'crush', label: 'Crush', kind: 'cli', supportsConnect: false, configFormat: 'json',
    binaries: ['crush'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: ({ xdg, home }) => [path.join(xdg, 'crush', 'crush.json'), path.join(home, '.crush.json')],
    configDirs: ({ xdg }) => [path.join(xdg, 'crush')],
    modelSource: true, defaultBaseURL: '',
    defaultModels: ['gpt-4o', 'claude-sonnet'],
    note: 'Pakai snippet JSON/env.'
  },
  {
    id: 'goose', label: 'Goose', kind: 'cli', supportsConnect: false, configFormat: 'yaml',
    binaries: ['goose'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_HOST'],
    configCandidates: ({ xdg, home }) => [path.join(xdg, 'goose', 'config.yaml'), path.join(home, '.config', 'goose', 'config.yaml')],
    configDirs: ({ xdg, home }) => [path.join(xdg, 'goose'), path.join(home, '.config', 'goose')],
    modelSource: true, defaultBaseURL: '',
    defaultModels: ['gpt-4o', 'deepseek-chat'],
    note: 'Pakai snippet env — config YAML tidak ditulis otomatis.'
  },
  {
    id: 'amp', label: 'Amp', kind: 'cli', supportsConnect: false, configFormat: 'json',
    binaries: ['amp'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: ({ xdg, home }) => [path.join(xdg, 'amp', 'settings.json'), path.join(home, '.amp', 'settings.json')],
    configDirs: ({ xdg }) => [path.join(xdg, 'amp')],
    modelSource: true, defaultBaseURL: '',
    defaultModels: ['gpt-4o', 'claude-sonnet'],
    note: 'Pakai snippet env.'
  },
  {
    id: 'aider', label: 'Aider', kind: 'cli', supportsConnect: false, configFormat: 'yaml',
    binaries: ['aider'],
    envKeys: ['OPENAI_API_BASE', 'OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: ({ home }) => [path.join(home, '.aider.conf.yml'), path.join(home, '.aider.model.settings.yml')],
    configDirs: () => [],
    modelSource: true, defaultBaseURL: '',
    defaultModels: ['gpt-4o', 'deepseek-chat'],
    note: 'Pakai snippet env (OPENAI_API_BASE / OPENAI_BASE_URL).'
  },
  {
    id: 'manicode', label: 'Manicode', kind: 'cli', supportsConnect: false, configFormat: null,
    binaries: ['manicode'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: () => [],
    configDirs: ({ xdg }) => [path.join(xdg, 'manicode')],
    modelSource: true, defaultBaseURL: '',
    defaultModels: ['deepseek-chat', 'gpt-4o'],
    note: 'Pakai snippet env.'
  },
  {
    id: 'claude', label: 'Claude Code', kind: 'agent', supportsConnect: false, configFormat: 'json',
    binaries: ['claude'],
    envKeys: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'],
    configCandidates: ({ home }) => [path.join(home, '.claude', 'settings.json'), path.join(home, '.claude.json')],
    configDirs: ({ home }) => [path.join(home, '.claude')],
    modelSource: true, defaultBaseURL: 'https://api.anthropic.com/v1',
    defaultModels: ['claude-sonnet-4.5', 'claude-opus-4.1', 'claude-haiku-4.5'],
    note: 'Butuh endpoint Anthropic-compatible; pakai snippet env kalau didukung.'
  },
  {
    id: 'codex', label: 'Codex CLI', kind: 'agent', supportsConnect: false, configFormat: 'toml',
    binaries: ['codex'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: ({ home }) => [path.join(home, '.codex', 'config.toml')],
    configDirs: ({ home }) => [path.join(home, '.codex')],
    modelSource: true, defaultBaseURL: 'https://api.openai.com/v1',
    defaultModels: ['gpt-5-codex', 'gpt-5'],
    note: 'Pakai snippet env — config TOML tidak ditulis otomatis.'
  },
  {
    id: 'gemini', label: 'Gemini CLI', kind: 'agent', supportsConnect: false, configFormat: 'json',
    binaries: ['gemini'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'GOOGLE_GEMINI_BASE_URL'],
    configCandidates: ({ home }) => [path.join(home, '.gemini', 'settings.json')],
    configDirs: ({ home }) => [path.join(home, '.gemini')],
    modelSource: true, defaultBaseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    note: 'Pakai endpoint OpenAI-compatible lewat snippet env kalau didukung.'
  },
  {
    id: 'copilot', label: 'GitHub Copilot CLI', kind: 'agent', supportsConnect: false, configFormat: 'json',
    binaries: ['copilot'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: ({ home, xdg }) => [path.join(home, '.copilot', 'config.json'), path.join(xdg, 'github-copilot', 'config.json')],
    configDirs: ({ home }) => [path.join(home, '.copilot')],
    modelSource: true, defaultBaseURL: '',
    defaultModels: ['gpt-4o', 'claude-sonnet'],
    note: 'Pakai snippet env kalau mendukung OPENAI_BASE_URL.'
  },
  {
    id: 'qwen', label: 'Qwen Code', kind: 'cli', supportsConnect: false, configFormat: 'json',
    binaries: ['qwen'],
    envKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'DASHSCOPE_API_KEY'],
    configCandidates: ({ home }) => [path.join(home, '.qwen', 'settings.json')],
    configDirs: ({ home }) => [path.join(home, '.qwen')],
    modelSource: true, defaultBaseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModels: ['qwen3-coder', 'qwen-max', 'qwen-plus'],
    note: 'Pakai snippet env (OpenAI-compatible).'
  },
  {
    id: 'freebuff', label: 'FreeBuff', kind: 'cli', supportsConnect: false, configFormat: 'json',
    binaries: ['freebuff'],
    envKeys: ['FREEBUFF_TOKEN', 'FREEBUFF_BASE_URL', 'OPENAI_BASE_URL', 'OPENAI_API_KEY'],
    configCandidates: ({ home, xdg }) => [path.join(xdg, 'freebuff', 'config.json'), path.join(home, '.freebuff', 'config.json')],
    configDirs: ({ home, xdg }) => [path.join(xdg, 'freebuff'), path.join(home, '.freebuff')],
    modelSource: true, defaultBaseURL: 'https://freebuff.llm.pm/v1',
    defaultModels: ['deepseek-v4.1-flash', 'solar-pro', 'solar-mini'],
    note: 'Model gratis via freebuff.llm.pm; bisa jadi sumber model untuk CLI lain (Mix/Collab).'
  }
];

const ROUTER_CANDIDATES = [
  { id: '9router', name: '9router', port: 20128 },
  { id: 'larpcode', name: 'Larpcode', port: 13420 },
  { id: 'ollama', name: 'Ollama', port: 11434 },
  { id: 'litellm', name: 'LiteLLM', port: 4000 },
  { id: 'lmstudio', name: 'LM Studio', port: 1234 },
  { id: 'vllm', name: 'vLLM', port: 8000 }
];

function safeRead(filePath, maxBytes = MAX_READ_BYTES) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return '';
    const fd = fs.openSync(filePath, 'r');
    try {
      const size = Math.min(st.size, maxBytes);
      const buf = Buffer.alloc(size);
      fs.readSync(fd, buf, 0, size, 0);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    return '';
  }
}

function isExecutableFile(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch (e) {
    return false;
  }
}

function buildSearchDirs(env, home) {
  const dirs = [];
  const add = (d) => { if (d && !dirs.includes(d)) dirs.push(d); };
  for (const part of String(env.PATH || '').split(path.delimiter)) {
    if (part) add(part);
  }
  for (const rel of EXTRA_BIN_DIRS) add(path.join(home, rel));
  return dirs;
}

function findBinary(binaries, dirs) {
  for (const name of binaries) {
    if (name.includes('/') || name.includes('\\')) {
      const abs = path.resolve(name);
      if (isExecutableFile(abs)) return abs;
      continue;
    }
    const exts = process.platform === 'win32' ? WIN_BIN_EXTS : [''];
    for (const dir of dirs) {
      for (const ext of exts) {
        const p = path.join(dir, name + ext);
        if (isExecutableFile(p)) return p;
      }
    }
  }
  return null;
}

function shellRcFiles(env, home) {
  const files = [
    path.join(home, '.bashrc'),
    path.join(home, '.bash_profile'),
    path.join(home, '.profile'),
    path.join(home, '.zshrc'),
    path.join(home, '.zprofile'),
    path.join(home, '.config', 'fish', 'config.fish')
  ];
  if (env.ZDOTDIR) files.push(path.join(env.ZDOTDIR, '.zshrc'), path.join(env.ZDOTDIR, '.zprofile'));
  return files.slice(0, MAX_RC_FILES);
}

function collectShellRc(env, home) {
  let out = '';
  for (const f of shellRcFiles(env, home)) {
    const text = safeRead(f);
    if (text) out += '\n# ' + f + '\n' + text;
  }
  return out;
}

function endpointVariants(endpoint) {
  const base = String(endpoint || '').replace(/\/+$/, '');
  if (!base) return [];
  const list = [base];
  if (base.includes('127.0.0.1')) list.push(base.replace('127.0.0.1', 'localhost'));
  if (base.includes('localhost')) list.push(base.replace('localhost', '127.0.0.1'));
  return list;
}

function textHasEndpoint(text, variants) {
  if (!text || !variants.length) return false;
  return variants.some(v => text.includes(v));
}

function modelNamesOf(entry) {
  if (!entry || !entry.models || typeof entry.models !== 'object' || Array.isArray(entry.models)) return [];
  return Object.keys(entry.models).sort();
}

function parseProviderConnection(configExists, configPath, endpoint, token, expectedModels) {
  if (!configExists) return { connected: false, stale: false, staleReason: null, error: null };
  let data;
  try {
    const text = fs.readFileSync(configPath, 'utf8');
    if (!text.trim()) return { connected: false, stale: false, staleReason: null, error: null };
    data = JSON.parse(text);
  } catch (e) {
    return { connected: false, stale: false, staleReason: null, error: path.basename(configPath) + ' tidak valid: ' + e.message };
  }
  const entry = data && typeof data === 'object' && data.provider && typeof data.provider === 'object'
    ? data.provider[ROUTER_PROVIDER_ID] : null;
  if (!entry) return { connected: false, stale: false, staleReason: null, error: null };
  const opts = entry.options || {};
  const reasons = [];
  if (String(opts.baseURL || '').replace(/\/+$/, '') !== endpoint) reasons.push('baseURL');
  if (token && opts.apiKey !== token) reasons.push('token');
  if (Array.isArray(expectedModels)) {
    const want = [...new Set(expectedModels)].sort();
    const have = modelNamesOf(entry);
    if (want.length !== have.length || want.some((v, i) => v !== have[i])) reasons.push('model');
  }
  const stale = reasons.length > 0;
  return {
    connected: true,
    stale,
    staleReason: stale ? reasons.join(', ') : null,
    error: null,
    baseURL: opts.baseURL || ''
  };
}

function probeHost(candidate, host, timeoutMs) {
  const url = `http://${host}:${candidate.port}/v1/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(50, timeoutMs));
  const started = Date.now();
  return fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal })
    .then(async (res) => {
      // Timeout baru dimatikan setelah body selesai dibaca supaya pembacaan tidak terpotong AbortError.
      try {
        const out = {
          id: candidate.id, name: candidate.name, port: candidate.port, url,
          running: true, ok: false, status: res.status, models: [], modelCount: 0, error: null
        };
        if (res.ok) {
          out.ok = true;
          try {
            const text = await res.text();
            const data = JSON.parse(text);
            const list = Array.isArray(data) ? data
              : Array.isArray(data && data.data) ? data.data
              : Array.isArray(data && data.models) ? data.models : [];
            const ids = [];
            for (const item of list) {
              const raw = typeof item === 'string' ? item : (item && (item.id || item.name || item.model));
              const s = typeof raw === 'string' ? raw.trim() : '';
              if (s && !ids.includes(s)) ids.push(s);
              if (ids.length >= 50) break;
            }
            out.models = ids.sort((a, b) => a.localeCompare(b));
            out.modelCount = ids.length;
          } catch (e) {
            out.ok = false;
            out.error = 'respons /v1/models bukan JSON';
          }
        } else {
          out.error = 'HTTP ' + res.status;
          await res.arrayBuffer().catch(() => {});
        }
        return { done: out };
      } finally {
        clearTimeout(timer);
      }
    })
    .catch((e) => {
      clearTimeout(timer);
      const aborted = e && e.name === 'AbortError';
      return {
        aborted,
        error: aborted ? `timeout setelah ${Math.max(50, timeoutMs)}ms` : 'tidak ada yang listen',
        elapsed: Date.now() - started
      };
    });
}

async function probeRouter(candidate, timeoutMs) {
  const budget = Math.max(50, Number(timeoutMs) || PROBE_TIMEOUT_MS);
  const deadline = Date.now() + budget;
  const empty = (url) => ({
    id: candidate.id, name: candidate.name, port: candidate.port, url,
    running: false, ok: false, status: 0, models: [], modelCount: 0, error: null
  });
  const first = await probeHost(candidate, '127.0.0.1', budget);
  if (first.done) return first.done;
  // Timeout dianggap tidak listen (bukan listen); error jaringan coba fallback IPv6 loopback.
  if (!first.aborted) {
    const remaining = Math.max(50, deadline - Date.now());
    const second = await probeHost(candidate, '[::1]', remaining);
    if (second.done) return second.done;
    return { ...empty(second.done ? second.done.url : `http://[::1]:${candidate.port}/v1/models`), error: second.aborted ? `timeout setelah ${budget}ms` : 'tidak ada yang listen' };
  }
  return { ...empty(`http://127.0.0.1:${candidate.port}/v1/models`), error: first.error };
}

async function probeRouters(opts = {}) {
  const port = Number(opts.port) || 0;
  const excludePorts = new Set((opts.excludePorts || []).map(Number).filter(n => Number.isFinite(n) && n > 0));
  if (port) excludePorts.add(port);
  const timeoutMs = Number(opts.timeoutMs) || PROBE_TIMEOUT_MS;
  const refText = String(opts.referenceText || '');
  const candidates = (opts.candidates || ROUTER_CANDIDATES).filter(c => !excludePorts.has(Number(c.port)));
  const results = await Promise.all(candidates.map(c => probeRouter(c, timeoutMs)));
  for (const r of results) {
    r.referencedBy = [];
    if (refText && (refText.includes(':' + r.port) || refText.includes('localhost:' + r.port) || refText.includes('127.0.0.1:' + r.port))) {
      r.referencedBy.push('config/env');
    }
  }
  return results;
}

// scanClients({ endpoint, port, excludePorts, tokens, modelNames, env, home, timeoutMs, candidates }) -> { clients, routers, summary, scannedAt }
async function scanClients(opts = {}) {
  const env = opts.env || process.env;
  const home = opts.home || env.HOME || os.homedir();
  const xdg = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const ctx = { env, home, xdg };
  const endpoint = String(opts.endpoint || '').replace(/\/+$/, '');
  const variants = endpointVariants(endpoint);
  const tokens = opts.tokens && typeof opts.tokens === 'object' ? opts.tokens : {};
  const expectedModels = Array.isArray(opts.modelNames) ? opts.modelNames : null;
  const dirs = buildSearchDirs(env, home);
  const rcText = collectShellRc(env, home);
  const envText = Object.entries(env)
    .filter(([k]) => /(BASE_URL|BASE|HOST|API_BASE)$/i.test(k))
    .map(([k, v]) => `${k}=${v}`).join('\n');
  const referenceText = rcText + '\n' + envText;

  const clients = [];
  for (const def of CLIENTS) {
    const binary = findBinary(def.binaries, dirs);
    const candidates = (def.configCandidates ? def.configCandidates(ctx) : []).filter(Boolean);
    const existing = candidates.find(p => fs.existsSync(p)) || null;
    const configPath = existing || candidates[0] || null;
    const configExists = !!existing;
    const configDirs = (def.configDirs ? def.configDirs(ctx) : []).filter(Boolean);
    const configDir = configDirs.find(d => fs.existsSync(d)) || configDirs[0] || null;
    const configDirExists = !!(configDir && fs.existsSync(configDir));
    const configText = configExists ? safeRead(configPath) : '';
    const installed = !!binary || configExists;
    const active = installed || configDirExists;
    const token = tokens[def.id] || '';

    let connected = false;
    let stale = false;
    let staleReason = null;
    let connectionVia = null;
    let error = null;

    if (def.supportsConnect) {
      const res = parseProviderConnection(configExists, configPath, endpoint, token, expectedModels);
      connected = res.connected;
      stale = res.stale;
      staleReason = res.staleReason || null;
      connectionVia = connected ? 'provider' : null;
      error = res.error || null;
    } else {
      if (configExists && textHasEndpoint(configText, variants)) {
        connected = true;
        connectionVia = 'config';
      } else if (textHasEndpoint(rcText, variants)) {
        connected = true;
        connectionVia = 'env';
      } else if (textHasEndpoint(envText, variants)) {
        connected = true;
        connectionVia = 'env';
      }
    }

    let note;
    if (!active) note = 'tidak terdeteksi di mesin ini';
    else if (connected && stale) note = 'perlu hubungkan ulang — config beda dengan gateway' + (staleReason ? ' (' + staleReason + ')' : '');
    else if (connected && connectionVia === 'provider') note = 'terhubung lewat provider kykloo-router';
    else if (connected) note = 'config/env menyebut gateway ini';
    else if (def.supportsConnect) note = 'terdeteksi — belum dihubungkan (bisa auto-connect)';
    else if (installed) note = 'terpasang — arahkan manual lewat snippet';
    else note = 'folder config ada — CLI belum terpasang di PATH';

    clients.push({
      id: def.id,
      label: def.label,
      kind: def.kind,
      installed,
      active,
      binary,
      configPath,
      configExists,
      configDir,
      configDirExists,
      configFormat: def.configFormat,
      supportsConnect: !!def.supportsConnect,
      connected,
      stale: !!stale,
      staleReason,
      connectionVia,
      envKeys: def.envKeys || [],
      note,
      error
    });
  }

  const routers = await probeRouters({
    port: opts.port,
    excludePorts: opts.excludePorts,
    timeoutMs: opts.timeoutMs,
    candidates: opts.routerCandidates,
    referenceText
  });

  const summary = {
    total: clients.length,
    installed: clients.filter(c => c.installed).length,
    active: clients.filter(c => c.active).length,
    connected: clients.filter(c => c.connected).length,
    autoConnectable: clients.filter(c => c.supportsConnect).length,
    routersRunning: routers.filter(r => r.running).length
  };

  return { endpoint, clients, routers, summary, scannedAt: Date.now() };
}

module.exports = {
  CLIENTS,
  ROUTER_CANDIDATES,
  ROUTER_PROVIDER_ID,
  ROUTER_ENTRY_NAME,
  ROUTER_NPM,
  xdgConfigDir,
  opencodeConfigPath,
  kiloConfigPath,
  scanClients,
  probeRouters
};
