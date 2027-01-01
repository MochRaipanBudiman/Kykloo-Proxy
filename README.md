# Kyklóo Proxy

Dashboard lokal + gateway OpenAI-compatible untuk mengelola banyak API key per model, lengkap dengan deteksi CLI/AI agent terpasang, token akses per CLI, dan monitoring pemakaian token. (Versi `0.5.4`.)

Gateway memutar API key secara round-robin per pool, dengan cooldown dan failover otomatis saat error/limit (401/402/403/408/429/5xx/network/timeout) tanpa jeda antar-percobaan. Cocok dipasang di satu mesin lalu dihubungkan ke Kilo CLI, OpenCode, atau agent lain yang mendukung `OPENAI_BASE_URL`.

## Install (release)

Pakai installer sesuai platform. Cukup Node.js 18+.

### Linux / macOS

```bash
curl -fsSL https://raw.githubusercontent.com/MochRaipanBudiman/Kykloo-Proxy/main/install.sh | bash
```

### Windows (PowerShell)

```powershell
.\install.ps1
```

Atau unduh langsung dari [GitHub Release v0.5.4](https://github.com/MochRaipanBudiman/Kykloo-Proxy/releases/tag/v0.5.4):
- `install.sh` — Linux / macOS
- `install.ps1` — Windows

## Jalankan

Setelah terpasang, jalankan:

```bash
npm install
npm start
```

Buka `http://127.0.0.1:27110`. Saat pertama kali dibuka, dashboard akan meminta pembuatan password (minimal 8 karakter).

Setelah password diset, dashboard wajib login. Centang **Remember Me** saat login (atau saat membuat password pertama kali) untuk auto login 30 hari di browser tersebut; jika tidak dicentang, login berakhir saat browser ditutup.

Selama server berjalan, ikon **Kyklóo** muncul di system tray/taskbar (Linux & Windows) dengan menu Buka Dashboard, Restart Server, Autostart ON/OFF, dan Keluar. Tray dikelola oleh proses server sehingga tetap muncul baik saat dijalankan lewat autostart (`kykloo --dashboard`) maupun manual (`kykloo`, `kykloo --server`, `npm start`, `node server.js`). Di Linux tray butuh desktop dengan dukungan AppIndicator/Ayatana; lingkungan headless (tanpa `DISPLAY`/`WAYLAND_DISPLAY`) otomatis melewati tray. Matikan manual dengan `--no-tray` atau `KYKLOO_NO_TRAY=1`.

### Perintah cepat

| Perintah | Keterangan |
|----------|------------|
| `npm start` | Jalankan server (port default 27110) |
| `kykloo` | Menu interaktif: Dashboard / Terminal / Settings / Reset password |
| `kykloo --dashboard` | Jalankan server background + buka browser |
| `kykloo --server` | Server di foreground (log di terminal) |
| `kykloo update` | Cek & pasang update terbaru dari GitHub Releases (prompt Update/Nanti; `--yes` tanpa konfirmasi) |
| `kykloo --reset-password` | Hapus password dashboard |

### Update aplikasi

Saat rilis baru tersedia di GitHub, dashboard menampilkan banner **Pembaruan tersedia** (dan menu terminal `kykloo` menawarkan **Update / Nanti**). Klik **Update** untuk mengunduh dan memasang rilis langsung dari dashboard — server restart otomatis dan dashboard memuat ulang ke versi baru. Tombol **Nanti** menyembunyikan banner untuk versi tersebut; kartu **Settings → Pembaruan Aplikasi** tetap bisa dipakai untuk cek/update kapan saja.

Dari terminal: `kykloo update` (atau `kykloo update --yes`). Data konfigurasi Anda (`pools.json`, `settings.json`, `usage.jsonl`, `.env`, file backup/log) selalu dilindungi: updater memindai, mem-backup dengan checksum SHA-256, memverifikasi setelah pemasangan, dan otomatis restore bila ada yang berubah. Bila update gagal, file kode lama dikembalikan (rollback). Cek otomatis bisa diatur lewat `UPDATE_CHECK_ENABLED`, `UPDATE_CHECK_INTERVAL_MS`, `UPDATE_CHECK_TIMEOUT_MS`, `UPDATE_API_URL`, dan `UPDATE_REPO` di `.env`.

## 3 Langkah Pakai Singkat

1. **Isi model pool** — tab **Models & Keys** → tambahkan nama model, Base URL provider, dan API key.
2. **Hubungkan CLI** — tab **Pakai di CLI** → klik **Hubungkan ke Kilo CLI** / **Hubungkan ke OpenCode**.
3. **Pilih model di CLI** — restart sesi CLI, pilih provider **Kyklóo Router**, lalu pilih model pool.

## Persyaratan

- Node.js ≥ 18
- Port 27110 bebas (bisa diubah via `PORT` atau `kykloo --port`)

## Ringkasan fitur utama

- Rotasi API key round-robin per pool dengan failover instan + cooldown (401/402/403/408/429/5xx/network/timeout)
- Budget pool (batas belanja harian/bulanan)
- Auto key-health (test key terjadwal)
- Deteksi CLI otomatis + koneksi ke OpenCode & Kilo CLI
- Dashboard monitoring (token, latensi, biaya estimasi)
- Auth dashboard (password + sesi cookie + Remember Me 30 hari / sesi browser)
- Notifikasi update aplikasi dari GitHub Releases + update langsung dari dashboard/terminal (Update/Nanti, data konfigurasi dilindungi & rollback otomatis)
- Tray desktop Linux & Windows (menu buka dashboard, restart, autostart, keluar)
- Gateway OpenAI-compatible: `/v1/models`, `/v1/chat/completions`, `/v1/embeddings`

Dokumentasi lengkap (API, environment variable, deploy Docker, dll.) tersedia di repo GitHub: https://github.com/MochRaipanBudiman/Kykloo-Proxy

---

© 2026 Kyklóo Proxy — Lisensi bebas untuk penggunaan pribadi/lokal.
