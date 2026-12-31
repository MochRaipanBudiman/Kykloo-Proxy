# CHANGELOG — Kyklóo Proxy

Riwayat versi per release (tag GitHub Release). Format ringkas: section per versi, bullet fitur utama.

## [v0.5.2] — 2026-12-31

**Refactor gateway + spesifikasi OpenAPI.**

### Ditambahkan
- **OpenAPI 3.0 spec** — `lib/openapi.js` baru melayani `GET /openapi.json` (36 path, 35 skema) untuk semua endpoint `/api/*` dan `/v1/*`; dikecualikan dari autentikasi dashboard seperti `/health` dan `/metrics`.
- **Dokumen mesin-baca** — skema request/response untuk auth, providers, pools, pool models/keys, export/import, quick-connect, fetch-models, sources, CLI/settings, stats, dan gateway `/v1/models`, `/v1/chat/completions`, `/v1/embeddings`.

### Diperbaiki
- **Hapus duplikasi kode gateway** — `routeChat` dan `routeEmbeddings` berbagi fungsi bersama: `resolveAndValidate()` (validasi model + pool), `checkBudget()` (penegakan budget pool), dan `runNonStream()` (loop rotasi key round-robin, failover 401/403/429 dengan cooldown, failover 5xx/jaringan, `markUsed`/`markCooldown`/`markError`). Perilaku respons (429 `all_keys_cooling` + `Retry-After`, 4xx diteruskan apa adanya, format error OpenAI) tetap sama.

### Test
- `test-units`: 36 PASS, 0 FAIL.
- `test-usage`: 25 PASS, 0 FAIL.
- `test-app`: semua assertion auth/pool/gateway lulus.

## [v0.5.0] — 2026-12-30

**Login, launcher, autostart, tray.**

### Ditambahkan
- **Login & password dashboard** — gate "Buat password" saat install pertama (minimal 8 karakter, hash scrypt zero-dep); sesi cookie HMAC-SHA256 HttpOnly + SameSite=Lax (default 30 hari, `AUTH_SESSION_DAYS`); ganti password dari tombol di header (sesi lama gugur); throttle login 10 percobaan/15 menit per IP. Token gateway `/v1` tidak terpengaruh.
- **Launcher `kykloo`** (jadi bin npm) — menu interaktif: Dashboard (server background + browser + tray), Terminal (server foreground), Settings (editor `.env`: port/key-health/autostart), Reset password. Flags: `--dashboard --server --settings --autostart on|off|status --reset-password --port --no-browser --no-tray --help --version`.
- **Autostart saat device start** — Linux `~/.config/autostart/kykloo.desktop`, Windows folder Startup (`kykloo.vbs`, tanpa jendela), macOS `~/Library/LaunchAgents/ai.kykloo.proxy.plist`.
- **Tray desktop** (`systray2`) — item Buka Dashboard / Restart Server / Autostart ON-OFF / Keluar; degradasi anggun di headless (Docker/SSH): tray dilewati, server tetap jalan. Icon `public/kykloo-tray.{png,ico}` digenerate zero-dep.
- **Installer release** — `install.sh` (Linux/macOS) + `install.ps1` (Windows): cek Node ≥ 18, `npm install -g` dari repo lokal atau GitHub, ter-pin ke versi release masing-masing.
- **Endpoint auth** — `GET /api/auth/status`, `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/logout`, `PUT /api/auth/password`; halaman `/login` mandiri. Belum login: `/api/*` → `401 login_required`, HTML → redirect `/login`.

### Test
- Suite baru `test-auth` (39 check: unit + integrasi) dan `test-launcher` (41 check).
- Uitest +6 check T-AUTH (gate first-run, setup, 401 tanpa cookie, halaman login, ubah password).

## [v0.4.0] — 2026-12-30

**Playground, embeddings, key-health, toggle biaya.**

### Ditambahkan
- **Playground** (tab ke-4) — tes pool & model langsung dari dashboard: pilih pool/`<pool>:<modelId>`, chat streaming/non-streaming, biaya per request (pricing × token), riwayat sesi (20 entri), shortcut Ctrl/Cmd+Enter.
- **`/v1/embeddings`** — endpoint embeddings OpenAI-compatible; routing pool/key sama seperti chat (round-robin, cooldown 401/403/429 hormati `Retry-After`, failover 5xx/jaringan, budget 429 `budget_exceeded`, pencatatan usage).
- **Auto key-health** — test key terjadwal semua pool via `GET <baseURL>/models` (default ON, interval 15 menit; `KEY_HEALTH_ENABLED` / `KEY_HEALTH_INTERVAL_MS`); perbarui `lastTestedAt`/`lastError`, bersihkan cooldown key sehat; statistik di `/api/cli-info`.
- **Toggle grafik Monitoring "Token | Biaya"** — mode Biaya memakai `estimated_cost` per bucket.
- **Kartu panduan first-run** "Mulai di sini" (3 langkah) saat pool masih kosong.

### Test
- App +9 check (T28 embeddings), prod +6 check (Instance H auto key-health), uitest +7 check (T-PG/T-QW).
- Guard liveness proses child di test-app/uitest/fluid (anti server yatim di port test).

## [v0.3.0] — 2026-12-29

**Cost tracking + budget pool.**

### Ditambahkan
- **Harga model (USD per 1M token)** — `GET/PUT /api/settings/pricing`; format `{ "gpt-4o": { "prompt": 2.5, "completion": 10 } }` (angka polos diterima); tersimpan di `settings.json`; editor card di tab Monitoring.
- **Estimasi biaya** — `estimated_cost` di totals/byPool/byClient/byModel/buckets/recent; KPI "Estimasi biaya".
- **Budget pool** — `budget { limit, period, currency }` per pool; gateway balas `429 budget_exceeded` saat `spendSince()` melewati limit; field + chip budget di UI.

## [v0.2.0] — 2026-12-29

**Pool multi-model + monitoring connection.**

### Ditambahkan
- **Pool multi-model** — 1 pool berisi N model yang berbagi satu set API key (`models[]`: `{ id, model, baseURL? }`; string polos diterima); tambah/kurang model setelah pool launch (`POST/DELETE /api/pools/:name/models`).
- **Model ID ber-prefix** — `<pool>:<modelId>` di CLI; nama pool tetap model default di `/v1/models`.
- **Monitoring connection view** — diagram pool→model dengan logo provider inline-SVG (nol konsumsi token/API), garis model menyala saat aktif; stat `byModel`.

[v0.5.0]: https://github.com/MochRaipanBudiman/Kykloo-Proxy/releases/tag/v0.5.0
[v0.4.0]: https://github.com/MochRaipanBudiman/Kykloo-Proxy/releases/tag/v0.4.0
[v0.3.0]: https://github.com/MochRaipanBudiman/Kykloo-Proxy/releases/tag/v0.3.0
[v0.2.0]: https://github.com/MochRaipanBudiman/Kykloo-Proxy/releases/tag/v0.2.0
[v0.5.2]: https://github.com/MochRaipanBudiman/Kykloo-Proxy/releases/tag/v0.5.2
