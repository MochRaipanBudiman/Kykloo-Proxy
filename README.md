# Kyklóo

Dashboard lokal + gateway OpenAI-compatible untuk mengelola banyak API key per model, lengkap dengan deteksi CLI/AI agent terpasang, token akses per CLI, dan monitoring pemakaian token. (Versi `0.5.1`.)

Satu proses Express (`server.js`, port `3000`) melayani tiga hal sekaligus:

| Bagian | Path | Fungsi |
|---|---|---|
| Dashboard | `/` | 4 tab: **Models & Keys** (termasuk seksi Providers), **Pakai di CLI**, **Monitoring**, **Playground** |
| Management API | `/api/*` | CRUD provider, pool, key, test key, ambil model, connect CLI, token per CLI, deteksi CLI, statistik pemakaian |
| Auth dashboard | `/api/auth/*` | `status`, `setup` (first-run), `login`, `logout`, `password` (ganti) — sesi cookie HMAC HttpOnly |
| Gateway OpenAI-compatible | `/v1/*` | `/v1/models` + `/v1/chat/completions` + `/v1/embeddings` dengan rotasi key round-robin, auth per-CLI, dan pencatatan usage |

CLI agent (Kilo CLI, OpenCode, atau apa pun yang mendukung `OPENAI_BASE_URL`) mengarah ke gateway ini. Gateway memilih key dari pool secara bergiliran; key yang kena limit/error otomatis di-cooldown dan request langsung dicoba dengan key berikutnya. Setiap request dicatat ke `usage.jsonl` dan diberi label CLI pemilik token.

Dashboard-nya **responsif/adaptif**: daftar provider, pool, token CLI, dan panel monitoring menyusun kolom otomatis mengikuti lebar layar (multi-kolom saat lega, menyempit saat layar kecil) tanpa overflow horizontal — nyaman di desktop, *split-screen*, maupun ponsel.

## Install

**Installer script** (asset GitHub Release — tanpa .exe/AppImage, cukup Node.js 18+):

```bash
curl -fsSL https://raw.githubusercontent.com/MochRaipanBudiman/Kykloo-Proxy/main/install.sh | bash
# atau dari repo: ./install.sh   |   Windows: .\install.ps1
```

**Tarik langsung dari repo GitHub** (npm global → command `kykloo`):

```bash
npm install -g github:MochRaipanBudiman/Kykloo-Proxy         # terbaru dari branch main
npm install -g github:MochRaipanBudiman/Kykloo-Proxy#v0.5.1  # pin ke release
kykloo   # menu interaktif: Dashboard / Terminal / Settings / Reset password
```

**Docker**: `docker compose up -d` → http://127.0.0.1:3000 (lihat [Deploy Production](#deploy-production)). Mode Docker/Tanpa tray: auth & gateway tetap jalan; tray desktop hanya aktif di mode launcher.

**Dari source** (tanpa install global):

```bash
git clone https://github.com/MochRaipanBudiman/Kykloo-Proxy.git
cd Kykloo-Proxy && npm install && npm start
```

## Jalankan

```bash
npm install
npm start
```

Buka `http://127.0.0.1:3000`. Install pertama: dashboard menampilkan gate **"Buat password dashboard"** (min. 8 karakter) sebelum bisa dipakai — lihat [Login & Password](#login--password-dashboard).

### Launcher `kykloo`

`kykloo` tanpa argumen membuka **menu interaktif**:

| Pilihan | Aksi |
|---|---|
| **1) Dashboard** (Enter) | Jalankan server (background, log `kykloo.log`) + buka browser; aktifkan **tray desktop** bila host GUI tersedia |
| **2) Terminal** | Server di foreground — log di terminal, Ctrl+C berhenti |
| **3) Settings** | Ubah port / key-health / autostart — tersimpan di `.env` |
| **4) Reset password** | Hapus password dashboard (gate setup muncul lagi) |
| **0) Keluar** | Tutup launcher |

Flag langsung (untuk script/autostart):

```bash
kykloo --dashboard            # sama seperti pilihan menu 1
kykloo --server               # server foreground
kykloo --settings             # editor settings non-interaktif (tampilkan .env)
kykloo --autostart on|off|status   # jalankan otomatis saat device start
kykloo --reset-password       # hapus password dashboard
kykloo --port 4000 --no-browser --no-tray
```

**Autostart** per platform: Linux `~/.config/autostart/kykloo.desktop`, Windows folder *Startup* (`kykloo.vbs`, tanpa jendela), macOS `~/Library/LaunchAgents/ai.kykloo.proxy.plist`. **Tray desktop** (systray2): item *Buka Dashboard / Restart Server / Autostart ON-OFF / Keluar*; headless (Docker/SSH) → tray dilewati anggun, server tetap jalan.

- `npm run proxy` — hanya gateway `/v1` tanpa dashboard (port `4000`, atau `PROXY_PORT`). Tetap memakai `settings.json` dan menulis `usage.jsonl` yang sama. Port `PROXY_PORT` dikecualikan dari pemindaian router lokal agar tidak bentrok.
- **Jangan jalankan `server.js` dan `proxy.js` bersamaan pada file data yang sama** — tiap proses punya store sendiri, dan mutasi antar-proses bisa saling menimpa (lost update). `npm run proxy` adalah *pengganti* untuk pemakaian gateway saja, bukan pelengkap dashboard.
- `npm test` — seluruh test sandbox (unit usage, unit settings/clients, app API/gateway, proxy, auth, launcher, prod). `npm run test:ui` — test UI headless Chrome (butuh `google-chrome`).
- Butuh Node.js >= 18 (memakai `fetch` bawaan dan `Readable.fromWeb`).

Saat pertama jalan, `settings.json` dibuat otomatis berisi peta token `tokens`:

```json
{
  "tokens": {
    "default": "ir-<hex>",
    "kilo": "ir-<hex>",
    "opencode": "ir-<hex>"
  },
  "apiToken": "ir-<hex>"
}
```

- `tokens.default` dipakai snippet generik/env; `apiToken` adalah cermin `tokens.default` untuk kompatibilitas mundur (file lama yang hanya punya `apiToken` otomatis dimigrasi).
- `tokens.kilo` dan `tokens.opencode` ditulis ke config masing-masing CLI saat **Hubungkan**, sehingga aktivitas tiap CLI bisa dibedakan di Monitoring.
- Gateway menerima token aktif mana pun dan menandai request dengan nama CLI-nya (`client`).

## 3 Langkah Pakai

Install pertama dimulai **kosong** — tanpa pool atau data contoh bawaan; semua isian di bawah dibuat sendiri.

1. **Isi model pool** — tab **Models & Keys** → tambahkan nama model (ID yang dibaca CLI), Base URL provider (tanpa `/chat/completions`), dan satu atau lebih API key. Tombol **Ambil model** mengambil daftar model dari endpoint `/models` provider.
2. **Hubungkan CLI** — tab **Pakai di CLI** → cek kartu **Deteksi CLI otomatis**, lalu klik **Hubungkan ke Kilo CLI** / **Hubungkan ke OpenCode**. Aplikasi menambahkan provider `kykloo-router` ke config global CLI (backup `.bak` dibuat; provider lain dan field `model` yang sudah ada tidak diubah) memakai token CLI tersebut.
3. **Pilih model di CLI** — restart sesi CLI, pilih provider **Kyklóo Router**, lalu pilih model pool yang diinginkan. Biarkan `npm start` jalan selama CLI dipakai. Pantau pemakaian di tab **Monitoring**.

## Konsep Model Pool

Satu pool = **satu atau lebih model** yang terlihat oleh CLI, berbagi satu set API key.

| Field | Arti |
|---|---|
| `name` | Nama pool — juga ID model default yang dikirim CLI ke gateway (mis. `deepseek-chat`) |
| `baseURL` | URL OpenAI-compatible provider, tanpa `/chat/completions` (mis. `https://api.deepseek.com/v1`) |
| `model` | ID model upstream default (cermin `models[0].model`; default = `name` kalau kosong) |
| `models[]` | Daftar model dalam pool: `{ id, model, baseURL? }` — `id` = segmen setelah `<pool>:`; `model` = ID model upstream; `baseURL` = override per model (opsional). Semua model berbagi `keys[]` pool |
| `keys[]` | Daftar API key + status (`used`, `cooldownUntil`, `lastError`, `lastUsedAt`, `lastTestedAt`, `addedAt`) |
| `budget` | Opsional — batas belanja pool: `{ limit, period, currency }`. `limit` = angka di atas `currency` (default USD) per `period` (`daily`/`monthly`, default `monthly`). Belanja lewat limit → gateway balas `429` kode `budget_exceeded` |

Contoh: pool bernama `qwen-super` dengan `model: qwen/qwen4-35b-a3b-uncensored` dan 3 API key Inferway. CLI meminta model `qwen-super`; gateway merutekan body dengan `model: qwen/qwen4-35b-a3b-uncensored` dan memutar 3 key tersebut.

Pool multi-model: `poolA` dengan `models: ['gpt-4o', { id: 'claude', model: 'claude-sonnet' }, 'gemini-pro']` dan 2 API key. CLI melihat `poolA` (model default `gpt-4o`), `poolA:claude`, dan `poolA:gemini-pro` di `/v1/models`; request dengan ID mana pun merutekan ke model itu memakai key pool secara round-robin. Model bisa **ditambah setelah pool dibuat** (`POST /api/pools/:name/models` atau tombol **+ Tambah model** di form/edit pool) tanpa mengganggu request yang sedang jalan.

Pool tanpa `models[]` (format lama v0.1) tetap didukung: daftar model diturunkan otomatis dari field `model`/nama pool.

### Aturan Rotasi & Failover

- **Round-robin** berdasarkan index key asli di pool.
- **401 / 403 / 429** → key di-cooldown (menghormati `Retry-After`; default 60 detik) → request yang sama langsung mencoba key berikutnya.
- **5xx / error jaringan** → coba key berikutnya tanpa cooldown panjang; `lastError` dicatat.
- Semua key sedang cooldown → HTTP `429` + header `Retry-After` (kode error `all_keys_cooling`).
- **4xx lain** (400/404/422) diteruskan apa adanya dari upstream.
- **Streaming SSE** (`"stream": true`) dipipe real-time, chunk pertama langsung diteruskan.
- Update status key ditulis atomic ke `pools.json` dan aman untuk request paralel.

### Biaya & Budget (opsional)

- **Harga model** —USD per 1 juta token, diatur lewat kartu **"Harga per 1M Token"** di tab Monitoring atau `PUT /api/settings/pricing`: `{ "gpt-4o": { "prompt": 2.5, "completion": 10 } }` (angka polos diterima = harga sama untuk prompt & completion). Tersimpan di `settings.json`.
- **Estimasi biaya** — `/api/stats` menghitung `estimated_cost` (total, `byPool`, `byClient`, `byModel`, per bucket grafik) dari token `usage.jsonl` × harga. Dashboard menampilkan KPI **Estimasi biaya** + chip biaya per pool. Model tanpa harga menyumbang $0 dan dihitung sebagai "tanpa harga" (`unpriced_requests`).
- **Budget pool** — field `budget` pada pool membatasi belanja per periode. Gateway menghitung belanja sejak awal periode (daily = 00:00 lokal, monthly = tanggal 1 00:00 lokal) dari `usage.jsonl`; bila `belanja >= limit` request ditolak `429` kode `budget_exceeded` (event tetap tercatat di usage). Penegakan butuh model yang sudah dihargai — tanpa harga, biaya $0 sehingga budget tidak pernah tersentuh.

### Sumber Model & Mix/Collab

Setiap agent CLI (OpenCode, Kilo, FreeBuff, Gemini CLI, Claude Code, Codex, Qwen, dll.) bisa jadi **sumber model**. Kyklóo menandai CLI dengan `modelSource` dan menyarankan `defaultModels` per sumber.

- **Provision** — `POST /api/sources/:id/provision` membuat pool otomatis dari `defaultModels` sebuah sumber. Nama pool = `<sumber>:<model>` (mis. `freebuff:deepseek-v4.1-flash`) dan field `source` terisi, sehingga model **ter-group per App** di picker CLI (`/v1/models` memakai `owned_by = source`).
- **Ambil model dari provider/CLI** — form pool punya opsi "Ambil model dari": memilih **provider** (API key tersimpan) mengisi Base URL + API key (bila keys masih kosong) lalu mengambil daftar model via `/models`; memilih **CLI terpasang** menawarkan `defaultModels` registry dan mengisi field `source` sesuai CLI.
- **Grouping** — tab **Models & Keys** mengelompokkan pool berdasarkan `source` (header per App).
- **Mix / Collab** — pool `type: "mix"` membagi request **round-robin ke beberapa model**; tiap key (member) boleh membawa `model`, `baseURL`, dan `source` sendiri, jadi token tidak habis di satu model:

  ```json
  {
    "name": "mix-coding", "type": "mix", "source": "collab", "baseURL": "https://api.inferway.ai/v1",
    "keys": [
      { "value": "sk-kilo", "model": "qwen3-coder",         "baseURL": "https://api.kilo.example/v1", "source": "kilo" },
      { "value": "sk-free", "model": "deepseek-v4.1-flash", "baseURL": "https://freebuff.llm.pm/v1",  "source": "freebuff" },
      { "value": "sk-qwen", "model": "qwen-max",            "baseURL": "https://dashscope.aliyuncs.com/compatible-mode/v1", "source": "qwen" }
    ]
  }
  ```

  Gateway memilih member berurutan (round-robin) dan melewati member yang cooldown. Di UI, baris key pool mix bisa ditulis `model | baseURL | apiKey` (atau `apiKey` saja).

- **Split / Orchestrator** — pool `type: "split"` memecah satu tugas ke beberapa tahap:
  - `strategy: "parallel"` — tugas yang sama dikirim ke **semua worker** (member) sekaligus, hasil digabung.
  - `strategy: "decompose"` — model **planner** dulu memecah tugas jadi subtask, tiap subtask dikerjakan worker (round-robin), lalu hasil digabung.
  - **Merge** — bila `split.merge` diisi, model merge menyintesis satu jawaban akhir; bila tidak, hasil di-concat dengan label `### nama-member`.
  - **Retry** — `split.retry` (0–5, default `1`): worker yang gagal dicoba ulang sejumlah `retry` kali; timeout per worker mengikuti `UPSTREAM_TIMEOUT_MS`. Kartu pool menampilkan diagram orchestrator (`planner → worker → merge` untuk split, `round-robin → member` untuk mix).
  - Satu request = **satu baris usage** (token seluruh worker diagregasi).

  ```json
  {
    "name": "split-orchestrator", "type": "split", "source": "orchestrator", "baseURL": "https://api.inferway.ai/v1",
    "split": {
      "strategy": "decompose",
      "planner": { "model": "gpt-4o", "baseURL": "https://api.openai.com/v1", "apiKey": "sk-..." },
      "merge":   { "model": "gpt-4o", "baseURL": "https://api.openai.com/v1", "apiKey": "sk-..." }
    },
    "keys": [
      { "value": "sk-kilo", "model": "qwen3-coder",         "source": "kilo" },
      { "value": "sk-free", "model": "deepseek-v4.1-flash", "baseURL": "https://freebuff.llm.pm/v1", "source": "freebuff" }
    ]
  }
  ```

## Base URL Provider Umum

| Provider | Base URL |
|---|---|
| Inferway | `https://api.inferway.ai/v1` |
| DeepSeek | `https://api.deepseek.com/v1` |
| Gemini (OpenAI-compatible) | `https://generativelanguage.googleapis.com/v1beta/openai` |
| OpenAI | `https://api.openai.com/v1` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| Groq | `https://api.groq.com/openai/v1` |
| Ollama (lokal) | `http://localhost:11434/v1` |

## Gateway `/v1`

Autentikasi: `Authorization: Bearer <token>` atau `x-api-key: <token>` (token default & per-CLI ada di `settings.json` / tab **Pakai di CLI**).

`body.model` yang diterima gateway: **nama pool** (merutekan ke model default pool) atau **`<pool>:<modelId>`** untuk model tambahan pada pool multi-model — daftar ID lengkap terlihat di `/v1/models` (pool multi-model listing **semua** model dengan bentuk ber-prefix, termasuk `<pool>:<modelId>` untuk model default; pool single-model lama tetap satu entri nama pool).

```bash
# daftar model = nama pool
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer ir-..."

# chat completion
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer ir-..." \
  -H "Content-Type: application/json" \
  -d '{"model":"deepseek-chat","messages":[{"role":"user","content":"halo"}]}'

# embeddings (input: string atau array string)
curl http://127.0.0.1:3000/v1/embeddings \
  -H "Authorization: Bearer ir-..." \
  -H "Content-Type: application/json" \
  -d '{"model":"deepseek-chat","input":["halo","dunia"]}'
```

Bentuk error mengikuti format OpenAI:

```json
{ "error": { "message": "...", "type": "rate_limit_error", "code": "all_keys_cooling" } }
```

### Pencatatan Usage (`usage.jsonl`)

Setiap request `/v1/chat/completions` dan `/v1/embeddings` yang terautentikasi menulis satu baris JSON ke `usage.jsonl` (append-only, nol dependensi). Field:

```json
{
  "time": 1790000000000,
  "pool": "deepseek-chat",
  "keyIndex": 1,
  "client": "kilo",
  "attempts": 2,
  "failovers": 1,
  "cooling": 1,
  "status": 200,
  "ok": true,
  "latencyMs": 640,
  "ttftMs": 180,
  "prompt_tokens": 120,
  "completion_tokens": 48,
  "total_tokens": 168,
  "source": "upstream",
  "model": "deepseek-chat",
  "stream": false,
  "error": ""
}
```

- `source` bernilai `"upstream"` bila token dihitung dari `usage` upstream, atau `"estimated"` bila upstream tidak mengirim `usage` (estimasi `ceil(jumlah karakter / 4)`).
- Untuk request streaming, gateway otomatis menambahkan `stream_options: { include_usage: true }` ke upstream dan membaca chunk `usage` terakhir tanpa mengubah stream yang diterima klien. Matikan dengan `STREAM_INCLUDE_USAGE=0`.
- Baris juga ditulis untuk request gagal (error upstream, `4xx` diteruskan, stream diputus klien dengan `ok: false` dan `error` terisi).
- Stream yang selesai **tanpa sentinel `data: [DONE]`** dicatat `ok: false` dengan `error: "stream selesai tanpa [DONE]"` (dianggap terpotong).
- Baca `usage.jsonl` di-cache berdasarkan `mtime+size` (polling 10 detik tidak membaca ulang file penuh selama tidak berubah).
- Rotasi otomatis: saat ukuran melewati `USAGE_MAX_BYTES` (default 20 MB), file aktif di-rename ke `usage.jsonl.1` dan file baru dimulai. File `.1` tidak lagi dihitung di `/api/stats` (dan tidak dihitung di tab Monitoring).
- Baris rusak di file diabaikan saat dibaca.

## Monitoring

Tab **Monitoring** di dashboard menampilkan:

- **KPI**: total request, token in/out, error rate, rata-rata latensi, rata-rata TTFT, total failover & cooldown, **estimasi biaya** (harga model × token).
- **Harga per 1M Token (USD)** — editor harga model langsung di dashboard (nama model + harga prompt/completion per 1M token); bahan estimasi biaya & budget pool.
- **Connection Pool → Model** — diagram connection per pool (pilih via chip): logo provider + node model, garis connection **menyala** saat model sedang dipakai aktif (request ≤ 15 menit terakhir, dari `usage.jsonl`). Murni ilustrasi dari data yang sudah ada — **tanpa panggilan API ke upstream/key model**.
- **Grafik token in/out** per bucket waktu (jam untuk `today`/`24h`, hari untuk `7d`/`30d`/`all`) dengan toggle mode **Token | Biaya** (mode Biaya = estimasi biaya per bucket dari harga model), dan **tabel 30 aktivitas terbaru** — selalu tampil.
- Grup can-fold (collapsed default): **Kesehatan pool & key + latensi**, **atribusi per CLI + event failover/cooldown**, **CLI terdeteksi + router lokal**.
- Filter rentang (`today`, `24h`, `7d`, `30d`, `all`) dan refresh otomatis tiap 10 detik selama tab aktif. Statistik (`/api/stats` + `/api/pools`) dipoll tiap 10 detik; hasil deteksi CLI (`/api/clients`, memuat probe router) hanya di-refresh bila sudah lebih dari 30 detik supaya tidak membebani.
- Ganti rentang saat request lama masih berjalan aman: respons lama dibuang (seq counter), hasil akhir selalu sesuai rentang terakhir yang dipilih.

## Login & Password (dashboard)

Password **hanya melindungi dashboard + Management API** — token gateway `/v1` (Bearer/x-api-key) tidak berubah, CLI yang sudah terhubung tetap jalan.

- **Install pertama**: dashboard menampilkan gate "Buat password dashboard" (minimal 8 karakter). Ganti password kapan saja via tombol **🔑 Ubah password** di header.
- **Sesi**: cookie `kykloo_session` HttpOnly + SameSite=Lax, HMAC-SHA256 ditandatangani `sessionSecret` di `settings.json`, default **30 hari** (`AUTH_SESSION_DAYS`). Ganti password → semua sesi lama gugur (login ulang).
- **Reset**: `kykloo --reset-password` (atau hapus blok `auth` di `settings.json`) → gate setup muncul lagi.
- **Anti brute-force**: maks 10 percobaan login per IP / 15 menit (429).
- Endpoint: `GET /api/auth/status`, `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/logout`, `PUT /api/auth/password`. Belum login → `/api/*` balas `401 login_required`, halaman HTML redirect ke `/login`.

## Playground & Auto Key-Health

- **Playground** (tab ke-4) — tes pool & model langsung dari dashboard tanpa menghubungkan CLI: pilih pool/model (nama pool = model default; `<pool>:<modelId>` untuk model lain), chat streaming/non-streaming, **biaya per request** (harga model × token respons), riwayat sesi (maks 20 entri). Shortcut: `Ctrl/Cmd+Enter` untuk kirim.
- **Auto key-health** — saat aktif (default), semua key pool di-test terjadwal via `GET <baseURL>/models`: `lastTestedAt`/`lastError` diperbarui dan cooldown key sehat dibersihkan — key mati ketahuan sebelum request user gagal. Setel via env: `KEY_HEALTH_ENABLED` (default `true`) dan `KEY_HEALTH_INTERVAL_MS` (default `900000` = 15 menit, min `1000`). Statistik round terakhir tersedia di `/api/cli-info` (`keyHealth`).

## Deteksi CLI Otomatis

Tab **Pakai di CLI** (dan ringkasan di **Monitoring**) memindai mesin secara otomatis, lalu di-cache 15 detik:

- **Binary** di `PATH` plus `~/.local/bin`, `~/.bun/bin`, `~/.npm-global/bin`, `~/go/bin`, `~/.cargo/bin`, `~/.deno/bin`.
- **Config dir / file** tiap CLI (`~/.config/<cli>`, `~/.<cli>`, dll. sesuai registry) dan referensi di shell rc (`~/.bashrc`, `~/.zshrc`, `~/.profile`).
- **Env proses** yang relevan (mis. `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, API key CLI).
- **Router lokal** yang sedang listen (`:20128` 9router, `:13420` larpcode, `:11434` Ollama, `:4000` LiteLLM, `:1234` LM Studio, `:8000` vLLM) dicek `/v1/models` dengan timeout singkat. Port `PROXY_PORT` dikecualikan dari daftar kandidat. Probe coba `127.0.0.1` lalu fallback `[::1]` (IPv6); respons lambat dianggap **tidak listen** (`running: false`) dengan pesan `timeout setelah Xms`.
- **Windows** didukung: binary dicari dengan ekstensi `.exe/.cmd/.bat`, config dir memakai `%APPDATA%` bila `XDG_CONFIG_HOME` tidak diset.

Registry mencakup 14 CLI/agent: OpenCode, Kilo CLI, Kilocode, Larpcode, Crush, Goose, Amp, Aider, Manicode, Claude Code, Codex, Gemini CLI, GitHub Copilot CLI, Qwen Code.

Hanya **OpenCode** dan **Kilo CLI** yang punya tombol **Hubungkan** (auto-write config). CLI lain mendapat status (terpasang / ada config / ada env) dan snippet untuk ditempel manual. Tombol **Scan ulang** memaksa pemindaian baru.

## Management API

| Method | Endpoint | Keterangan |
|---|---|---|
| `GET` | `/api/providers` | Daftar provider di `opencode.json` — API key **tidak** dikirim mentah: `{ id, name, baseURL, hasApiKey, apiKeyMasked, models[] }` |
| `POST` | `/api/providers` | Tambah provider (`name`, `baseURL`, `apiKey`, `model`) |
| `GET` | `/api/providers/:id/key` | Reveal API key mentah secara eksplisit (`{ id, apiKey }`) — hanya dipanggil tombol **Lihat** |
| `PUT` | `/api/providers/:id` | Ubah provider; `apiKey` kosong/tidak dikirim = pertahankan key lama |
| `DELETE` | `/api/providers/:id` | Hapus provider |
| `GET` | `/api/pools` | Semua pool + status key |
| `POST` | `/api/pools` | Tambah pool (`name`, `baseURL`, `model?`, `models[]?`, `keys[]`, `type?` `single`\|`mix`\|`split`, `source?`, `split?` untuk tipe split, `budget?` `{ limit, period, currency }`) |
| `GET` | `/api/sources` | Daftar agent CLI sumber model (`{ id, label, kind, defaultBaseURL, defaultModels[] }`) |
| `POST` | `/api/sources/:id/provision` | Buat pool otomatis dari `defaultModels` sumber (`{ models?, baseURL?, apiKey? }`); nama pool `<id>:<model>` |
| `PUT` | `/api/pools/:name` | Ubah `baseURL` / `model` / `models[]` / `keys` (status key lama dipertahankan) / `budget` (`null` = hapus budget) |
| `DELETE` | `/api/pools/:name` | Hapus pool |
| `POST` | `/api/pools/:name/models` | Tambah model ke pool yang sudah jalan (`{ model, id?, baseURL? }` atau array `models[]`) — keys & status key tidak tersentuh; id duplikat → `409` |
| `DELETE` | `/api/pools/:name/models/:id` | Hapus satu model dari pool (model terakhir tidak bisa dihapus → `400`) |
| `PUT` | `/api/pools/:name/keys` | Ganti daftar key (status key yang sama dipertahankan) |
| `POST` | `/api/pools/:name/keys` | Tambah satu key (`{ "key": "..." }`) |
| `DELETE` | `/api/pools/:name/keys/:index` | Hapus key berdasarkan index |
| `POST` | `/api/pools/:name/keys/:index/reset` | Reset `used`, cooldown, `lastError` |
| `GET` | `/api/export` | Export semua pool sebagai JSON (`{ app: 'kykloo', version: 1, exportedAt, pools }`) — tombol **↓ Export** di tab Models & Keys |
| `POST` | `/api/import` | Import pool dari JSON — bentuk `{ pools: { nama: {...} } }`, array pool, atau satu objek pool; response `{ ok, added[], updated[], invalid[{ name, reason }], total }` — tombol **↑ Import** |
| `POST` | `/api/pools/:name/test` | Test semua key (`{}`) atau satu key (`{ "index": 1 }`) via `GET <baseURL>/models` |
| `POST` | `/api/fetch-models` | Ambil daftar model (`{ baseURL, keys[] }` atau `{ baseURL, apiKey }`) |
| `GET` | `/api/model-sources` | Daftar terpadu form pool: providers (opencode config) + registry CLI dengan flag `installed` |
| `POST` | `/api/model-sources/models` | Daftar model per sumber (`{ kind: 'provider'\|'cli', id }`); provider: `/models` live (fallback model config), CLI: `defaultModels` registry |
| `GET` | `/api/cli-info` | Endpoint, token default, peta `tokens`, daftar pool, status target CLI (termasuk token per target & flag `stale`) |
| `GET` | `/api/settings/pricing` | Peta harga model (USD per 1M token) — `{ ok, pricing }` |
| `PUT` | `/api/settings/pricing` | Set harga model — `{ pricing: { "nama model": { prompt, completion } } }` atau angka polos; tersimpan di `settings.json`, dipakai estimasi biaya & penegakan budget |
| `POST` | `/api/connect/:target` | Tulis provider `kykloo-router` ke config `kilo` / `opencode` memakai token target |
| `DELETE` | `/api/connect/:target` | Hapus provider `kykloo-router` saja dari config target |
| `POST` | `/api/settings/token` | Putar token akses `/v1` — body `{ "client": "kilo" }` (opsional; default `default`). Client harus `default`, `kilo`, `opencode`, atau client yang sudah punya token; selain itu `400`. Response `{ ok, client, token, tokens }` |
| `GET` | `/api/clients` | Hasil deteksi CLI & router lokal (cache 15 detik): `{ endpoint, clients[], routers[], summary, scannedAt }` |
| `POST` | `/api/clients/scan` | Paksa scan ulang CLI & router |
| `GET` | `/api/stats?range=today` | Statistik usage (`today` \| `24h` \| `7d` \| `30d` \| `all`): `totals`, `buckets`, `byPool`, `byClient`, `recent` (30 terbaru) |
| `GET` | `/api/quick-connect` | Daftar preset provider untuk Quick Connect (OpenAI, Anthropic, DeepSeek, Gemini, OpenRouter, Groq, Ollama, Inferway, FreeBuff) |
| `POST` | `/api/quick-connect` | Buat pool dari preset (`{ presetId, apiKey, model?, poolName? }`) — `model` harus string; pool duplikat `409` |
| `GET` | `/health` | Health check: `200 { status: 'ok', checks }` bila pools/settings terbaca + folder usage writable; `503 { status: 'degraded' }` bila ada yang rusak |
| `GET` | `/metrics` | Metrics format Prometheus text (`kykloo_uptime_seconds`, `kykloo_pools`, `kykloo_keys_total/active`, `kykloo_requests/errors/tokens_today_total`) — untuk scrape Grafana/Prometheus |

Contoh membuat pool via API (body `POST /api/pools`):

```bash
curl -X POST http://127.0.0.1:3000/api/pools \
  -H 'Content-Type: application/json' \
  -d '{"name":"deepseek-chat","baseURL":"https://api.deepseek.com/v1","keys":["sk-...","sk-..."]}'
```

Pool multi-model — satu set API key untuk beberapa model (tambah/hapus model setelah pool jalan: `POST`/`DELETE /api/pools/:name/models`):

```bash
curl -X POST http://127.0.0.1:3000/api/pools \
  -H 'Content-Type: application/json' \
  -d '{"name":"pool-a","baseURL":"https://api.inferway.ai/v1","keys":["sk-..."],"models":["gpt-4o",{"id":"claude","model":"claude-sonnet"},"gemini-pro"]}'
```

Error API management berbentuk `{ "error": "pesan" }`. Error gateway (`/v1/*`) berbentuk OpenAI `{ "error": { "message", "type", ... } }` — termasuk JSON request rusak (`invalid_request_error`).

Semua `/api/*` punya guard origin: request browser dengan `Origin` beda host atau `sec-fetch-site: cross-site` ditolak `403` (`origin tidak diizinkan`); request tanpa header `Origin` (curl/skrip) tetap boleh.

## Konfigurasi CLI

| Target | Path default | Catatan |
|---|---|---|
| OpenCode | `$XDG_CONFIG_HOME/opencode/opencode.json` (default `~/.config/opencode/opencode.json`) | Seksi **Providers** di tab **Models & Keys** juga membaca/menulis file ini; memakai `tokens.opencode` |
| Kilo CLI | `$XDG_CONFIG_HOME/kilo/kilo.json` (fallback `kilo/opencode.json` kalau `kilo.json` belum ada) | Memakai `tokens.kilo` |

Entri yang ditulis tombol hubungkan:

```json
{
  "provider": {
    "kykloo-router": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Kyklóo Router",
      "options": {
        "baseURL": "http://127.0.0.1:3000/v1",
        "apiKey": "ir-<token CLI>"
      },
      "models": {
        "deepseek-chat": { "name": "deepseek-chat" }
      }
    }
  }
}
```

Snippet generik untuk CLI lain:

```bash
export OPENAI_BASE_URL="http://127.0.0.1:3000/v1"
export OPENAI_API_KEY="ir-<token default>"
export OPENAI_MODEL="deepseek-chat"   # = nama pool
```

Kalau token CLI diputar, port/endpoint berubah, atau daftar model pool berubah (pool baru/hapus), status target di tab **Pakai di CLI** menjadi **Perlu hubungkan ulang** (detail alasan `staleReason`: `baseURL`, `token`, `model`); klik **Hubungkan ulang** untuk menulis ulang config. Memutar token `default` tidak membuat Kilo/OpenCode stale karena masing-masing punya token sendiri.

## Environment Variables

| Variabel | Default | Keterangan |
|---|---|---|
| `PORT` | `3000` | Port `server.js` |
| `HOST` | `127.0.0.1` | Alamat listen (lokal saja secara default) |
| `PUBLIC_URL` / `GATEWAY_URL` | — | URL publik gateway; dipakai `endpointUrl()` (ditambah `/v1` bila belum berakhiran `/v1`) untuk snippet & config CLI |
| `POOLS_PATH` | `<app>/pools.json` | Lokasi file pool |
| `SETTINGS_PATH` | `<app>/settings.json` | Lokasi token akses (`tokens` map) |
| `USAGE_PATH` | `<app>/usage.jsonl` | Lokasi log pemakaian |
| `USAGE_MAX_BYTES` | `20971520` (20 MB) | Batas ukuran `usage.jsonl` sebelum rotasi ke `.1` |
| `STREAM_INCLUDE_USAGE` | aktif (`1`) | Set `0` untuk mematikan injeksi `stream_options.include_usage` ke upstream |
| `KILO_CONFIG` | — | Override path config Kilo CLI |
| `OPENCODE_CONFIG` | — | Override path config OpenCode |
| `PROXY_PORT` | `PORT` / `4000` | Port `proxy.js` (gateway saja) |
| `COOLDOWN_MS` | `60000` | Cooldown default untuk 401/403/429 tanpa `Retry-After` |
| `UPSTREAM_TIMEOUT_MS` | `120000` | Timeout ke upstream |
| `TEST_TIMEOUT_MS` | `15000` | Timeout test key / ambil model |
| `NODE_ENV` | `development` | `production` mengaktifkan log JSON + request log |
| `LOG_FORMAT` | `json` di production, `text` di dev | `json` \| `text` — format structured logging |
| `LOG_REQUESTS` | aktif di production | Catat request log (method/path/status/durasi; tanpa header/body) |
| `RATE_LIMIT_ENABLED` | `true` | Matikan rate limiter bila perlu |
| `RATE_LIMIT_WINDOW_MS` | `900000` (15 mnt) | Window rate limit fixed-window per IP |
| `RATE_LIMIT_MAX` | `1000` | Batas request per IP untuk `/api` |
| `RATE_LIMIT_GATE_MAX` | `6000` | Batas request per IP untuk `/v1` (gateway) |
| `TRUST_PROXY` | — | Di balik reverse proxy: `true` \| `loopback` \| daftar IP → `req.ip` ikuti `X-Forwarded-For` (rate limit per-klien asli) |
| `BACKUP_MAX` | `5` | Jumlah arsip backup `.bak-*` untuk pools/settings |
| `SSL_KEY_PATH` / `SSL_CERT_PATH` | — | Aktifkan TLS langsung di app (pasangan; file harus ada — fail-fast). Alternatif: reverse proxy Caddy/nginx |

## Struktur Proyek

```
Kyklóo/
├── server.js          # dashboard + /api/* + /v1/* (satu proses) + /health + /metrics
├── proxy.js           # alias gateway saja (port 4000 / PROXY_PORT) + /health
├── lib/
│   ├── gateway.js     # router /v1: auth per-CLI, rotasi key, cooldown, failover, streaming + meter usage
│   ├── store.js       # pools.json: normalisasi, mutasi sinkron, tulis atomic + backup ter-rotasi
│   ├── settings.js    # settings.json: peta token akses per CLI (cache mtime+size, backup .corrupt-* + .bak)
│   ├── usage.js       # usage.jsonl: append, rotasi, baca (cache), agregasi statistik
│   ├── clients.js     # registry + scanner deteksi CLI/agent & router lokal (staleReason model/token/baseURL)
│   ├── config.js      # konfigurasi terpusat: muat .env/.env.<NODE_ENV>, validasi fail-fast
│   ├── log.js         # structured logging (json/text) + request logger tanpa secret
│   ├── ratelimit.js   # rate limiter fixed-window per-IP (zero-dep)
│   ├── security.js    # security headers (CSP, nosniff, frame, referrer, permissions)
│   └── backup.js      # rotasi backup .bak + .bak-<ts> bersama
├── public/index.html  # UI 3 tab (desktop + mobile bottom nav)
├── test/              # test sandbox: test-usage, test-units, test-app, test-proxy, test-quick-connect, test-prod, uitest (CDP)
├── Dockerfile         # image production multi-stage (node:22-alpine, non-root, healthcheck)
├── docker-compose.yml # compose app + profil monitoring (Prometheus + Grafana)
├── deploy/prometheus.yml # scrape config /metrics
├── .github/workflows/ci.yml # CI: test (node 20/22) + docker build
├── .env.example       # template konfigurasi production
├── pools.json         # data pool Anda (tidak di-commit; dibuat otomatis kosong saat start pertama)
└── usage.jsonl        # log pemakaian (tidak di-commit; dibuat saat request pertama)
```

## Deploy Production

### Docker (disarankan)

```bash
docker compose up -d                 # app saja
docker compose --profile monitoring up -d  # + Prometheus (:9090) & Grafana (:3100)
```

Data (pools/settings/usage) persist di volume `./data` → container `/app/data`.
Cek kesehatan: `curl http://localhost:3000/health` → `{"status":"ok",...}`.

### Tanpa Docker

```bash
NODE_ENV=production HOST=0.0.0.0 PORT=3000 npm start
```

Salin `.env.example → .env` (atau `.env.production`) lalu sesuaikan; app memuatnya otomatis saat start (env yang sudah diset menang).

### TLS

Dua pilihan:
1. **App langsung**: set `SSL_KEY_PATH` + `SSL_CERT_PATH` (fail-fast bila file tidak ada) → app serve HTTPS.
2. **Reverse proxy** (lebih umum): Caddy/nginx terminasi TLS lalu teruskan ke `127.0.0.1:3000`. Contoh Caddy:
   ```
   kykloo.example.com {
     reverse_proxy 127.0.0.1:3000
   }
   ```

### Graceful shutdown

`SIGTERM`/`SIGINT` → berhenti terima koneksi baru, tunggu request berjalan selesai, force-exit setelah 10 detik (koneksi SSE menggantung tidak menahan selamanya).

### Rate limiting & security headers

- `/api`: fixed-window per IP, default 1000 request / 15 menit (`RATE_LIMIT_*`).
- `/v1`: default 6000 request / 15 menit (`RATE_LIMIT_GATE_MAX`); 429 berbentuk OpenAI `{ error: { message, type, code } }`.
- 429 membawa `Retry-After` + `X-RateLimit-Limit/Remaining/Reset`.
- Di balik reverse proxy set `TRUST_PROXY=true` (atau `loopback`/daftar IP) agar `req.ip` mengikuti `X-Forwarded-For` — tanpa itu semua klien terlihat sebagai satu IP proxy.
- Semua response membawa CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`; `/api` ditambah `Cache-Control: no-store`.
- Tradeoff CSP: `'unsafe-inline'` untuk style/script dipakai karena `index.html` memakai inline `<style>`/`<script>` dan Google Fonts — ketat tanpa refactor asset, longgar tapi lazim untuk app lokal satu-file.

## Keamanan & Data Lokal

- `pools.json` berisi API key asli dan `settings.json` berisi token akses — keduanya (plus `usage.jsonl*`) masuk `.gitignore`, jangan dibagikan.
- Server hanya listen di `127.0.0.1` secara default; jangan expose ke jaringan publik tanpa mengubah `HOST` dan mengamankan token. Management API menolak request lintas-origin (`Origin` / `sec-fetch-site`).
- **Backup otomatis**: setiap tulis `pools.json`/`settings.json` membuat `.bak` (terbaru) + arsip `.bak-<ts>` ter-rotasi (maks `BACKUP_MAX`, default 5). File config CLI yang ditulis juga selalu di-backup. `settings.json` rusak di-backup ke `.corrupt-<ts>` sebelum ditimpa. Field lain di luar `provider.kykloo-router` tidak diubah.
- **Logging tidak mencatat secret**: request log hanya method/path/status/durasi — tanpa header/body (API key & token tidak pernah masuk log).
- Token sensitif di UI selalu di-mask; reveal hanya saat tombol **Lihat** ditekan (raw key provider diambil dari `/api/providers/:id/key`, tidak ikut di daftar). Endpoint statistik tidak mengembalikan isi API key.
