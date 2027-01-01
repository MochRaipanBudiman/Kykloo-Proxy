# Kyklóo Proxy

> **Rilis perdana:** v0.1.0 — ini adalah release pertama Kyklóo Proxy.

Dashboard lokal + gateway OpenAI-compatible untuk mengelola banyak API key per model, lengkap dengan deteksi CLI/AI agent terpasang, token akses per CLI, dan monitoring pemakaian token.

Gateway memutar API key secara round-robin per pool, dengan cooldown dan failover otomatis saat error/limit (401/402/403/408/429/5xx/network/timeout) tanpa jeda antar-percobaan. Cocok dipasang di satu mesin lalu dihubungkan ke Kilo CLI, OpenCode, atau agent lain yang mendukung `OPENAI_BASE_URL`.

## Tampilan Dashboard

Begini tampilan dashboard Kyklóo Proxy — semua tab utama, tanpa perlu install dulu:

### Models & Keys

Kelola provider, pool model, dan API key; lihat endpoint gateway langsung di atas.

![Models & Keys](docs/screenshots/dashboard-models-keys.png)

### Pakai di CLI

Hubungkan Kyklóo ke Kilo CLI / OpenCode dengan satu klik, plus token akses per CLI.

![Pakai di CLI](docs/screenshots/dashboard-cli.png)

### Usage / Analytics

Monitoring token, latensi, failover, biaya estimasi, dan aktivitas terbaru per CLI.

![Usage / Analytics](docs/screenshots/dashboard-monitor.png)

### Playground

Uji chat completion langsung dari dashboard tanpa keluar dari browser.

![Playground](docs/screenshots/dashboard-playground.png)

### Settings

Konfigurasi server, password, pembaruan aplikasi, dan rollback.

![Settings](docs/screenshots/dashboard-settings.png)

## Install

Pakai installer sesuai platform. Cukup Node.js 18+.

### Linux / macOS

```bash
curl -fsSL https://raw.githubusercontent.com/MochRaipanBudiman/Kykloo-Proxy/main/install.sh | bash
```

### Windows (PowerShell)

```powershell
.\install.ps1
```

## Jalankan

Setelah terpasang, jalankan:

```bash
npm install
npm start
```

Buka `http://127.0.0.1:27110`. Saat pertama kali dibuka, dashboard akan meminta pembuatan password (minimal 8 karakter).

Setelah password diset, dashboard wajib login. Centang **Remember Me** saat login (atau saat membuat password pertama kali) untuk auto login 30 hari di browser tersebut; jika tidak dicentang, login berakhir saat browser ditutup.

Selama server berjalan, ikon **Kyklóo** muncul di system tray/taskbar (Linux & Windows) dengan menu Buka Dashboard, Restart Server, Autostart ON/OFF, dan Keluar.

### Perintah cepat

| Perintah | Keterangan |
|----------|------------|
| `npm start` | Jalankan server (port default 27110) |
| `kykloo` | Menu interaktif: Dashboard / Terminal / Settings / Reset password |
| `kykloo --dashboard` | Jalankan server background + buka browser |
| `kykloo --server` | Server di foreground (log di terminal) |
| `kykloo update` | Cek & pasang update terbaru dari GitHub Releases (backup otomatis sebelum update) |
| `kykloo rollback` | Pulihkan versi & data user dari backup update sebelumnya |
| `kykloo rollback --list` | Lihat daftar backup update yang tersedia |
| `kykloo --reset-password` | Hapus password dashboard |

### Update aplikasi

Saat rilis baru tersedia di GitHub, dashboard menampilkan banner **Pembaruan tersedia**. Klik **Update** untuk mengunduh dan memasang rilis langsung dari dashboard — server restart otomatis dan dashboard memuat ulang ke versi baru.

Sebelum file baru dipasang, Kyklóo otomatis membuat backup persisten berisi data user (`pools.json` termasuk API key, `settings.json`, `usage.jsonl`, `.env`, file backup) dan kode versi lama. Data konfigurasi selalu dilindungi dan tidak ditimpa saat update. Jika update bermasalah, buka **Settings → Pembaruan Aplikasi → Rollback** atau jalankan `kykloo rollback` untuk kembali ke versi sebelumnya beserta data user dari backup. Backup disimpan di `~/.local/share/kykloo-backup/updates` (bisa diubah lewat `KYKLOO_UPDATE_BACKUP_DIR`).

## 3 Langkah Pakai

1. **Isi model pool** — tab **Models & Keys** → tambahkan nama model, Base URL provider, dan API key.
2. **Hubungkan CLI** — tab **Pakai di CLI** → klik **Hubungkan ke Kilo CLI** / **Hubungkan ke OpenCode**.
3. **Pilih model di CLI** — restart sesi CLI, pilih provider **Kyklóo Router**, lalu pilih model pool.

## Persyaratan

- Node.js ≥ 18
- Port 27110 bebas (bisa diubah via `PORT` atau `kykloo --port`)

## Fitur Utama

- Rotasi API key round-robin per pool dengan failover instan + cooldown
- Budget pool (batas belanja harian/bulanan)
- Auto key-health (test key terjadwal)
- Deteksi CLI otomatis + koneksi ke OpenCode & Kilo CLI
- Dashboard monitoring (token, latensi, biaya estimasi)
- Auth dashboard (password + sesi cookie + Remember Me 30 hari)
- Notifikasi update aplikasi + update langsung dari dashboard/terminal
- Tray desktop Linux & Windows
- Gateway OpenAI-compatible: `/v1/models`, `/v1/chat/completions`, `/v1/embeddings`
- Port fallback otomatis (auto-increment saat port utama sibuk)