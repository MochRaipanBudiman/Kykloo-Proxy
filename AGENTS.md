# AGENTS.md — Kyklóo

## Ringkasan & Stack Teknologi
- Bahasa: JavaScript (CommonJS, Node.js >= 18)
- Framework: Express 4
- Build tool: tidak ada (jalankan langsung dengan `node`)
- Database: tidak ada — penyimpanan file JSON/JSONL (`pools.json`, `settings.json`, `usage.jsonl`, `opencode.json`)

Aplikasi lokal satu proses (port `3000`, listen `127.0.0.1`) yang menggabungkan:

| Bagian | Path | Isi |
|---|---|---|
| Dashboard | `/` | UI 3 tab: Models & Keys (berisi seksi Providers + Model Pools), Pakai di CLI, Monitoring |
| Management API | `/api/*` | CRUD provider/pool/key, test key, ambil model, connect CLI, token per CLI, deteksi CLI, statistik usage |
| Gateway OpenAI-compatible | `/v1/*` | `/v1/models` + `/v1/chat/completions`, rotasi key round-robin + failover, auth per-CLI, meter usage |

## Struktur Folder Utama
- `server.js`: entry point utama — middleware produksi (security headers, request log, rate limit `/api` + `/v1`), `/health` + `/metrics` (Prometheus text), guard origin `/api`, seluruh route `/api/*`, mount gateway `/v1`, cache deteksi CLI 15 detik (`excludePorts: [PROXY_PORT]`, `modelNames` dari pool), `ensureClientTokens()`, backup rotation `.bak`/`.bak-<ts>` (`MAX_BACKUPS` dari `BACKUP_MAX`), `endpointUrl()` sadar `PUBLIC_URL`/`HOST`, error handler (bentuk OpenAI untuk `/v1`), graceful shutdown SIGTERM/SIGINT (force-exit 10d), TLS opsional via `SSL_KEY_PATH`/`SSL_CERT_PATH` (`https.createServer`), banner start via logger terstruktur.
- `proxy.js`: alias tipis gateway saja (tanpa dashboard), port `PROXY_PORT || PORT || 4000`; memakai `settings.json` + menulis `usage.jsonl` yang sama; `/health` sendiri, security headers, rate limit `/v1`, request log, graceful shutdown — konsisten dengan server.js.
- `lib/gateway.js`: router `/v1` — auth token (`Bearer` / `x-api-key`) via `settings.matchToken()` yang mengisi `req.client`, rotasi round-robin (cursor index asli), cooldown 401/403/429 + `Retry-After`, failover 5xx/jaringan, streaming SSE dengan `Transform` meter + `StringDecoder` (parse SSE, inject `stream_options.include_usage`), pencatatan satu baris usage per request terautentikasi (termasuk error/4xx/abort), timeout upstream. Pool `mix`: per-key endpoint/model (`picked.baseURL || pool.baseURL`, `picked.model || pool.model`) sehingga round-robin membagi beban antar model. Pool `split`: `runSplit()` (planner `decompose` / worker `parallel` → merge concat atau `merge`-model) via helper `callChatJSON()`; `/v1/models` memakai `owned_by = pool.source`. Pool multi-model: `resolveModel(pools, modelName)` (ekspor, dipakai `routeChat` + test) resolve nama pool persis → `models[0]`, atau `"<pool>:<modelId>"` → entri cocok (pencocokan id kandidat penuh — nama pool boleh mengandung ':', case-sensitive, deterministik); `/v1/models` mengeluarkan entri nama pool (model default) + `<pool>:<modelId>` untuk semua model pool multi-model (pool single-model tetap satu entri nama pool — kompat v0.1); prioritas model upstream: override per-key (mix) → entri model (`model`/`baseURL`) → `pool.model` → nama request; usage record `pool` = nama pool, `model` = nama model upstream, `modelId` = id entri model dalam pool (kunci `byModel`/diagram connection).
- `lib/store.js`: baca/normalisasi/mutasi `pools.json` (`createPoolStore(filePath, { maxBackups })`, `normalizeKey`, `normalizePool`, `normalizeSplit`, `normalizeModel`, `poolModels`), tulis atomic tmp+rename **dengan backup ter-rotasi** (`lib/backup.js`) sebelum rename, `mutate()` sinkron tanpa `await` di dalamnya. Pool punya `type` (`single`|`mix`|`split`) + `source` (grouping per App) + `split` (`{ strategy: parallel|decompose, planner, merge }`); `normalizeKey` mempertahankan `model`/`baseURL`/`source` per-key untuk member mix/split. Multi-model: `normalizeModel(raw)` → `{ id, model, baseURL }` (string polos diterima; `id` default = `model`); `poolModels(pool)` = daftar model efektif (pool tanpa `models[]` diturunkan dari `model`/nama — kompat mundur v0.1); field `model` pool = cermin `models[0].model` (invariant); id duplikat dalam satu pool diambil yang pertama.
- `lib/settings.js`: `settings.json` — peta `tokens` per CLI (`{ default, kilo, opencode, ... }`) + `apiToken` cermin `tokens.default` untuk kompatibilitas; migrasi otomatis file lama; cache baca `mtime+size`; backup `.corrupt-<ts>` saat file rusak **dan backup ter-rotasi `.bak` tiap tulis**; `ensureToken`, `rotateToken(client)` → `{ client, token }`, `matchToken`/`tokenMatches` (timingSafeEqual), `cleanClient`, `isValidClientId`, `tokensMap()`.
- `lib/usage.js`: `createUsage({ filePath, maxBytes })` → `{ filePath, maxBytes, record, readAll, stats }`; append-only JSONL, cache parse `mtime+size`, rotasi `<file>` → `<file>.1` saat melewati `maxBytes` (default 20 MB), lewati baris rusak, `stats({ range })` → `{ range, generatedAt, file, maxBytes, totals, buckets, byPool, byClient, byModel, recent }`; bucket jam untuk `today`/`24h`, hari untuk `7d`/`30d`/`all`; `ceilDiv4(chars)` untuk estimasi token. `byModel` = agregat per `pool::modelId` (event lama tanpa `modelId` jatuh ke `pool::model`); fields requests/tokens/latensi/error_rate + `lastUsedAt` per grup — bahan diagram connection monitoring (model aktif = `lastUsedAt` ≤ 15 menit).
- `lib/clients.js`: registry statis 15 CLI/agent (`CLIENTS`, termasuk FreeBuff); tiap entri bisa punya `modelSource` + `defaultModels` (+ `defaultBaseURL`) sebagai sumber model. Kandidat router lokal (`ROUTER_CANDIDATES`, `PROXY_PORT` dikecualikan), `scanClients({ endpoint, port, excludePorts, tokens, modelNames, env, home, timeoutMs, routerCandidates })` → `{ endpoint, clients[], routers[], summary, scannedAt }`, `probeRouters()` (fallback IPv6 `[::1]`, timeout = `running: false`), `parseProviderConnection()` → `staleReason` (`baseURL`/`token`/`model`), helper path config (`opencodeConfigPath`, `kiloConfigPath`, `xdgConfigDir` — `APPDATA` di Windows). Hanya `opencode` & `kilo` yang `supportsConnect: true`.
- `lib/config.js` (baru): `loadConfig({ root })` → muat `.env` + `.env.<NODE_ENV>` (tidak menimpa env yang sudah ada), validasi fail-fast (`PORT`/`PROXY_PORT` integer, `PUBLIC_URL` http(s), `SSL_*` berpasangan & file ada), ekspos `config` (port, host, logFormat, rateLimit*, backupMax, ssl*, timeout*). `parseEnvLine`/`loadEnvFile` diekspor untuk unit test.
- `lib/log.js` (baru): `createLogger({ format, level })` → `debug/info/warn/error(msg, meta)`; `json` = satu baris JSON per event (produksi/ELK), `text` = `[time] LEVEL app msg k=v` (dev); `requestLogger()` middleware mencatat method/path/status/durationMs TANPA header/body (anti-secret).
- `lib/ratelimit.js` (baru): `createRateLimiter({ enabled, windowMs, max, keyFn, errorBody })` → middleware fixed-window per-IP; header `X-RateLimit-Limit/Remaining/Reset` + `Retry-After` saat 429; `errorBody` opsional (bentuk body 429 — `/v1` pakai bentuk OpenAI `{ error: { message, type, code } }`); sweep bucket saat >10k; `reset()`/`stats()` untuk test.
- `lib/security.js` (baru): `createSecurityHeaders()` → CSP (`default-src 'self'` + `'unsafe-inline'` style/script karena UI inline + Google Fonts), `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, HSTS saat TLS, `Cache-Control: no-store` untuk `/api`.
- `lib/metrics.js` (baru): `createMetricsHandler({ store, usage, version })` → handler `/metrics` Prometheus text (uptime, pools, keys total/active, requests/errors/tokens today) — dipakai server.js DAN proxy.js (satu bentuk).
- `lib/backup.js` (baru): `backupFile(filePath, maxBackups)` → salin `.bak` terbaru + arsip `.bak-<ts>`, rotasi simpan maks `maxBackups` arsip; best-effort (gagal backup tidak membatalkan penulisan). Dipakai store + settings.
- `public/index.html`: UI lengkap (HTML + CSS + JS inline). 3 tab (Models & Keys = seksi **Quick Connect** + Providers + Model Pools; CLI = 3 kartu inti + akordion panduan; Monitoring = ringkasan + grup `<details>` can-fold). **Quick Connect**: grid 9 preset provider (OpenAI, Anthropic, DeepSeek, Gemini, OpenRouter, Groq, Ollama, Inferway, FreeBuff) dengan one-click connection — klik preset → dialog input API key + pilih model + nama pool → pool otomatis dibuat. Mobile bottom nav 3 kolom, drawer bottom-sheet, cooldown ticker, dialog konfirmasi, token per CLI (mask/reveal/rotate), kartu deteksi CLI + tombol scan, tab Monitoring (6 KPI, grafik token, aktivitas terbaru tampil langsung; pool/latensi, byClient/event failover, CLI terdeteksi/router lokal dalam grup can-fold; **Key Health grid** dengan progress bar sehat/warning/critical + status chip per pool; **Connection Pool → Model** diagram connection (chip pilih pool per pool; node pool + node model berlogo provider inline SVG per hostname Base URL/source — OpenAI/Anthropic/DeepSeek/Gemini/OpenRouter/Groq/Ollama/Inferway/FreeBuff + fallback inisial; garis connection pool→model menyala `var(--cyan)` + glow saat model aktif ≤15 menit, meredap bila sudah, putus-putus bila belum dipakai; label `N req · M tok` per model; murni dari `state.pools` + `state.stats.byModel` — **tanpa panggilan API upstream**; menggantikan Key Mapping lama v0.1); range filter, auto-refresh 10 detik saat tab aktif). Pool di-group per `source`; form pool **type-first** (Tipe → nama → Base URL dengan preset provider via datalist → sumber → model → keys; field split hanya muncul saat tipe Split, hint keys ikut tipe). Tab CLI diringkas jadi **3 kartu inti** (Endpoint & Akses, Hubungkan ke CLI + sub-seksi Sumber Model, Deteksi CLI + Router Lokal) + **accordion "Panduan & Referensi"** (cara pakai, config JSON, snippet env, base URL) supaya menu lebih sederhana. Layout **fluid/adaptif**: grid `repeat(auto-fit,minmax(min(100%,Npx),1fr))` — daftar provider/pool multi-kolom saat lega & 1 kolom saat sempit, token & target CLI berdampingan, KPI + panel Monitoring `auto-fit`, tinggi chart `clamp(120px,20vh,170px)`, `<select>` tema gelap (`appearance:none` + chevron SVG); tanpa horizontal overflow di desktop/split-screen/mobile. Kartu grid memakai `min-width:0` (anti gepeng), kartu provider/pool `minmax(min(100%,360px),1fr)` (2 kolom hanya saat lega, <~780px area daftar turun ke 1 kolom), form kanan `minmax(280px,340px)`, chip model & BASE URL pakai ellipsis/`overflow-wrap:anywhere`, tombol aksi `flex:none` (tidak terpotong), header/aksi kartu `flex-wrap:wrap`.
- `pools.example.json`: contoh format `pools.json`.
- `pools.json`, `settings.json`, `usage.jsonl*`: data lokal berisi API key/token/log — di-ignore, jangan di-commit.

## File Konfigurasi Terdeteksi
- `package.json`: dependency `express`, script `start` / `proxy` / `dev` / `test` / `test:ui`, `bin` `kykloo` → `server.js` (npm install -g dari GitHub), versi `0.2.0`.
- `package-lock.json` (versi ikut `0.2.0`).
- `.gitignore`: `pools.json`, `settings.json`, `usage.jsonl`, `usage.jsonl.1`, `*.bak`, `*.bak-*`, `*.corrupt-*`, `*.tmp-*`, `node_modules/`, dll.
- `README.md`: dokumentasi lengkap penggunaan, API, env, snippet CLI, monitoring, deteksi CLI.
- `PRODUCTION-READINESS.md` dihapus dari repo (checklist internal lane product-capability); ringkasan kesiapan production hidup di README bagian **Deploy Production**.
- `test/`: test sandbox — `test-usage.mjs` (unit usage), `test-units.mjs` (unit settings + clients/probe), `test-app.mjs` (API/gateway end-to-end, spawn server di port 3999 + mock upstream 4100), `test-proxy.mjs` (proxy 4001 + upstream 4101), `test-quick-connect.mjs` (preset + pool otomatis, port 3997), `test-prod.mjs` (production readiness: health/rate limit/headers/logging JSON/TLS/graceful shutdown/backup/metrics/config — 7 instance server sandbox, port 3996-3997), `uitest.mjs` (UI headless Chrome/CDP, port 3999; screenshot ke `/tmp/opencode/iw/*.png`), `uitest-fluid.mjs` (verifikasi layout fluid: overflow + jumlah kolom grid + audit clamping teks/tombol/judul/label di dalam kad, di 1440/1024/768/390px; server 3998 + upstream 4108 + Chrome 9334; screenshot `fluid-*.png`). Script: `npm test` (backend, termasuk test-prod), `npm run test:ui`, `npm run test:fluid`, `npm run test:prod`.
- `AGENTS.md`: file ini.
- Config CLI yang disentuh (di luar proyek):
  - OpenCode: `$XDG_CONFIG_HOME/opencode/opencode.json` atau `~/.config/opencode/opencode.json`
  - Kilo CLI: `$XDG_CONFIG_HOME/kilo/kilo.json` (fallback `kilo/opencode.json`)

## Perintah Penting
- Install: `npm install`
- Run: `npm start` → `http://127.0.0.1:3000`
- Gateway saja: `npm run proxy` (port `4000`, atau `PROXY_PORT=4001 npm run proxy`)
- Dev: `npm run dev` (sama dengan `npm start`)
- Docker: `docker compose up -d` (+ `--profile monitoring` untuk Prometheus/Grafana)
- Test: `npm test` (unit usage → unit settings/clients → app API/gateway → proxy → quick connect → production readiness; semua sandbox, port 3995–3999/4100/4101) dan `npm run test:ui` (UI CDP headless), `npm run test:prod` (production readiness saja).
- Test cepat syntax: `node --check server.js && node --check proxy.js && node --check lib/gateway.js && node --check lib/usage.js && node --check lib/clients.js && node --check lib/settings.js && node --check lib/config.js && node --check lib/log.js && node --check lib/ratelimit.js && node --check lib/security.js && node --check lib/backup.js && node --check lib/store.js`

## Environment Variables
| Variabel | Default | Fungsi |
|---|---|---|
| `PORT` | `3000` | Port server utama |
| `HOST` | `127.0.0.1` | Alamat listen |
| `NODE_ENV` | `development` | `production` → log JSON + request log aktif |
| `LOG_FORMAT` | json (prod) / text (dev) | `json` \| `text` — structured logging |
| `LOG_REQUESTS` | aktif di production | Request log (method/path/status/durasi, tanpa header/body) |
| `RATE_LIMIT_ENABLED` | `true` | Nyalakan/matikan rate limiter |
| `RATE_LIMIT_WINDOW_MS` | `900000` | Window fixed-window per IP |
| `RATE_LIMIT_MAX` | `1000` | Batas `/api` per IP |
| `RATE_LIMIT_GATE_MAX` | `6000` | Batas `/v1` per IP |
| `TRUST_PROXY` | — | Di balik reverse proxy: `true`/`loopback`/daftar IP → `req.ip` ikuti XFF |
| `BACKUP_MAX` | `5` | Arsip backup `.bak-*` pools/settings |
| `SSL_KEY_PATH` / `SSL_CERT_PATH` | — | TLS langsung di app (fail-fast bila file hilang) |
| `PUBLIC_URL` / `GATEWAY_URL` | — | URL publik gateway untuk `endpointUrl()` (snippet & config CLI); `/v1` ditambahkan otomatis bila belum ada |
| `POOLS_PATH` | `<app>/pools.json` | Path file pool |
| `SETTINGS_PATH` | `<app>/settings.json` | Path file token (`tokens` map) |
| `USAGE_PATH` | `<app>/usage.jsonl` | Path log usage |
| `USAGE_MAX_BYTES` | `20971520` (20 MB) | Batas ukuran file usage sebelum rotasi ke `.1` |
| `STREAM_INCLUDE_USAGE` | aktif | `0` mematikan injeksi `stream_options.include_usage` ke upstream |
| `KILO_CONFIG` | — | Override path config Kilo CLI |
| `OPENCODE_CONFIG` | — | Override path config OpenCode |
| `PROXY_PORT` | `PORT` / `4000` | Port `proxy.js` |
| `COOLDOWN_MS` | `60000` | Cooldown default key limit |
| `UPSTREAM_TIMEOUT_MS` | `120000` | Timeout request ke upstream |
| `TEST_TIMEOUT_MS` | `15000` | Timeout test key / ambil model |

## Endpoint Penting
- Gateway: `GET /v1/models`, `POST /v1/chat/completions` (auth: `Authorization: Bearer <token>` atau `x-api-key`; token aktif dari `settings.tokens`; request ditandai `client`).
- **Quick Connect**: `GET /api/quick-connect` (daftar 9 preset provider: OpenAI, Anthropic, DeepSeek, Gemini, OpenRouter, Groq, Ollama, Inferway, FreeBuff), `POST /api/quick-connect` (body: `{ presetId, apiKey, model?, poolName? }` → buat pool otomatis dengan preset yang dipilih; `model` harus string).
- **Production**: `GET /health` (200 ok / 503 degraded + `checks` pools/settings/usage), `GET /metrics` (Prometheus text: uptime, pools, keys total/active, requests/errors/tokens today).
- Pool: `GET/POST /api/pools` (body dukung `type` `single`|`mix`|`split` + `source` + `split`; `keys` boleh objek `{ value, model, baseURL, source }` untuk member mix/split), `PUT/DELETE /api/pools/:name`, `PUT/POST /api/pools/:name/keys`, `DELETE /api/pools/:name/keys/:index`, `POST /api/pools/:name/keys/:index/reset`, `POST /api/pools/:name/test`.
- Multi-model pool: `POST/PUT /api/pools` menerima `models[]` (entri `{ id, model, baseURL? }` atau string polos; `model` pool = cermin `models[0].model`); `POST /api/pools/:name/models` (tambah model ke pool yang jalan — keys & status key tidak tersentuh; id duplikat → `409`), `DELETE /api/pools/:name/models/:id` (hapus satu model; model terakhir → `400`); `/v1/models` listing nama pool (model default) + `<pool>:<modelId>`; `body.model` gateway menerima nama pool atau `<pool>:<modelId>` (via `resolveModel`, diexport untuk test).
- Sumber model: `GET /api/sources` (daftar CLI `modelSource` + `defaultModels`), `POST /api/sources/:id/provision` (buat pool `<id>:<model>` otomatis dari `defaultModels`; body `{ models?, baseURL?, apiKey? }`).
- Model: `POST /api/fetch-models` (`{ baseURL, keys[] }` atau `{ baseURL, apiKey }`; coba tiap key berurutan untuk 401/403/429).
- Sumber model form pool: `GET /api/model-sources` (providers opencode config + registry CLI dengan flag `installed`), `POST /api/model-sources/models` (`{ kind: 'provider'|'cli', id }` → provider: `/models` live dengan key tersimpan, fallback model deklarasi config; CLI: `defaultModels` registry tanpa network). Form pool punya opsi **"Ambil model dari"** yang mengisi Base URL + API key (bila keys masih kosong) + daftar model otomatis.
- Provider (editor `opencode.json`): `GET/POST /api/providers`, `GET /api/providers/:id/key` (reveal raw key), `PUT/DELETE /api/providers/:id`. `GET /api/providers` tidak mengirim raw key (`hasApiKey` + `apiKeyMasked`).
- CLI: `GET /api/cli-info` (endpoint, `token` default, `tokens` map, pools, `targets` dengan `token` per target + `stale` + `staleReason`), `POST/DELETE /api/connect/:target` (`kilo` | `opencode`, menulis token target), `POST /api/settings/token` (`{ client? }` → `{ ok, client, token, tokens }`; client divalidasi).
- Deteksi CLI: `GET /api/clients` (cache 15 detik), `POST /api/clients/scan` (paksa scan).
- Monitoring: `GET /api/stats?range=today|24h|7d|30d|all`.

## Konvensi Penulisan Kode
- CommonJS (`require` / `module.exports`), Node >= 18 (`fetch`, `AbortController`, `Readable.fromWeb`).
- Semua mutasi state key lewat `store.mutate()` yang sinkron — jangan `await` di dalam callback `mutate()` agar update paralel tidak hilang.
- Error API management: `{ error: "<pesan>" }`; error gateway: bentuk OpenAI `{ error: { message, type, code? } }` — termasuk JSON request rusak di `/v1/*` (`invalid_request_error` / `api_error`). Guard origin: `Origin` beda host atau `sec-fetch-site: cross-site` ke `/api/*` → `403`.
- Route async dibungkus `wrap()`; `express.json({ limit: '25mb' })` dan `express.static('public')` wajib terdaftar **sebelum** route API.
- Penulisan file JSON (pool, settings, config CLI) selalu atomic: tulis `.tmp-*` lalu `renameSync`; config CLI membuat backup `.bak` + arsip `.bak-<timestamp>` (rotasi maks 5, `MAX_BACKUPS`); `settings.json` rusak di-backup `.corrupt-<ts>` sebelum diganti.
- Cache: `settings.read()` dan `usage.readAllEvents()` di-cache per `mtimeMs:size` (invalid otomatis saat file berubah); `/api/clients` cache 15 detik dan di-invalidate saat pool/connect/token berubah.
- Path portabel: `os.homedir()` + `XDG_CONFIG_HOME` (Windows: `APPDATA`; jangan hardcode `/home/...`).
- Timeout fetch selalu memakai `AbortController` + `clearTimeout` setelah body dibaca; timeout probe router = tidak listen (`running: false`).
- Usage: `usage.record(entry)` dipanggil sekali per request terautentikasi; `record` men-spread `{ time: Date.now(), ...entry }` sehingga `entry.time` eksplisit menang. `source` = `"upstream"` bila `usage` dari upstream ada, `"estimated"` bila dihitung dengan `ceilDiv4`. Stream tanpa `[DONE]` → `ok: false`, `error: "stream selesai tanpa [DONE]"`.
- Stream: parse SSE lewat buffer baris (`StringDecoder`), jangan mengubah byte stream ke klien; `res.on('close')` membatalkan upstream dan menandai `ok: false`.
- Token per CLI: nama client divalidasi `cleanClient()` / `isValidClientId()` (`/^[a-z0-9][a-z0-9_-]{0,31}$/i`, fallback `default`); `rotateToken('default')` selalu memperbarui `apiToken`.
- Route yang mengubah token/connect/pool wajib meng-invalidate `clientsCache` (`clientsCache = null`).
- Stale deteksi CLI: `parseProviderConnection(...)` membandingkan `baseURL`, `token`, dan daftar `models` vs `modelNames` pool → `staleReason` (`baseURL`/`token`/`model`).
- Model sources & mix: tiap CLI bisa `modelSource` + `defaultModels` (+ `defaultBaseURL`); provision membuat pool bernama `<source>:<model>` dengan `source` terisi (grouping per App via `owned_by` di `/v1/models`). Pool `type: "mix"` membagi request round-robin antar member — tiap key boleh punya `model`/`baseURL`/`source` sendiri; gateway pakai `picked.baseURL || pool.baseURL` + `picked.model || pool.model`. Pool `type: "split"` orkestrasi planner→worker→merge (`strategy` `parallel`|`decompose`, opsional `merge`-model + `retry` 0–5 default 1 untuk retry worker gagal; timeout per worker = `UPSTREAM_TIMEOUT_MS`); satu request = satu baris usage agregat. UI: baris key mix `model | baseURL | apiKey`; planner/merge `model | baseURL | apiKey`; kartu pool split/mix menampilkan diagram orchestrator.
- Konvensi ID model CLI: nama pool (model default) + `"<pool>:<modelId>"` untuk model tambahan pool multi-model; resolusi case-sensitive & deterministik (urutan insertion pool), tetap bekerja saat nama pool mengandung ':' (konvensi provision `<source>:<model>`); semua model dalam satu pool berbagi `keys[]` (rotasi round-robin tidak berubah).
- Pesan UI dan komentar kode berbahasa Indonesia.
- Data key/token sensitif tidak ditampilkan penuh di UI (mask) dan tidak ditulis ke log; raw key provider hanya via `GET /api/providers/:id/key`.

## Skill Global yang Relevan
- `/run/media/moch-raipan-budiman/New Volume/AI SKILL/Skill/`
- `javascript-pro`, `backend-patterns`, `api-design`, `security-review`, `test-master`, `debugging-wizard`, `verification-loop`, `code-reviewer`, `frontend-patterns`.

## Catatan Lingkungan Live (Jangan Diganggu Saat Testing)
- Config asli pengguna: `~/.config/opencode/opencode.json` — berisi provider `inferway-1`, `inferway-2`, `inferway-3` (model `qwen/qwen4-35b-a3b-uncensored`, base `https://api.inferway.ai/v1`) dan `9router` (model Claude Sonnet 5.5, base `http://localhost:20128/v1`). Jangan modifikasi/hapus saat tes dan jangan jalankan tombol hubungkan terhadap config asli.
- Sesi 9router live berjalan di `localhost:20128` dan larpcode di `localhost:13420` — hanya boleh di-probe read-only (`GET /v1/models`), jangan dihentikan.
- Test wajib memakai sandbox: `HOME=/tmp/...`, `XDG_CONFIG_HOME=/tmp/...`, `PATH` berisi binary palsu + `process.execPath` untuk spawn server, `POOLS_PATH`, `SETTINGS_PATH`, `USAGE_PATH`, port selain `3000` (mis. `3999`), mock upstream lokal (mis. `4100`), dan proxy di port lain (mis. `4001`).
- `pools.json` di proyek saat ini `{ "pools": {} }` — biarkan bersih; `settings.json` lama (hanya `apiToken`) otomatis dimigrasi saat `npm start` pertama kali; `usage.jsonl` dibuat saat request pertama.

## Alur Kerja
1. Scan struktur & file terkait sebelum mengubah.
2. Jalankan server di sandbox env untuk tes backend/gateway; UI dites headless Chrome (CDP) di desktop 1440×900 dan mobile 390×844.
3. Setelah perubahan: `node --check` file yang diubah + ulangi tes gateway/API/UI.
4. Perbarui `README.md` dan `AGENTS.md` bila endpoint, env, atau perilaku berubah.
