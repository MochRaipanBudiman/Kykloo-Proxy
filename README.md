# Kyklóo Proxy

Dashboard lokal + gateway OpenAI-compatible untuk mengelola banyak API key per model, lengkap dengan deteksi CLI/AI agent terpasang, token akses per CLI, dan monitoring pemakaian token. (Versi `0.5.2`.)

Gateway memutar API key secara round-robin per pool, dengan cooldown dan failover otomatis saat error/limit. Cocok dipasang di satu mesin lalu dihubungkan ke Kilo CLI, OpenCode, atau agent lain yang mendukung `OPENAI_BASE_URL`.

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

Atau unduh langsung dari [GitHub Release v0.5.2](https://github.com/MochRaipanBudiman/Kykloo-Proxy/releases/tag/v0.5.2):
- `install.sh` — Linux / macOS
- `install.ps1` — Windows

## Jalankan

Setelah terpasang, jalankan:

```bash
npm install
npm start
```

Buka `http://127.0.0.1:3000`. Saat pertama kali dibuka, dashboard akan meminta pembuatan password (minimal 8 karakter).

### Perintah cepat

| Perintah | Keterangan |
|----------|------------|
| `npm start` | Jalankan server (port default 3000) |
| `kykloo` | Menu interaktif: Dashboard / Terminal / Settings / Reset password |
| `kykloo --dashboard` | Jalankan server background + buka browser |
| `kykloo --server` | Server di foreground (log di terminal) |
| `kykloo --reset-password` | Hapus password dashboard |

## 3 Langkah Pakai Singkat

1. **Isi model pool** — tab **Models & Keys** → tambahkan nama model, Base URL provider, dan API key.
2. **Hubungkan CLI** — tab **Pakai di CLI** → klik **Hubungkan ke Kilo CLI** / **Hubungkan ke OpenCode**.
3. **Pilih model di CLI** — restart sesi CLI, pilih provider **Kyklóo Router**, lalu pilih model pool.

## Persyaratan

- Node.js ≥ 18
- Port 3000 bebas (bisa diubah via `PORT` atau `kykloo --port`)

## Ringkasan fitur utama

- Rotasi API key round-robin per pool dengan cooldown & failover otomatis
- Budget pool (batas belanja harian/bulanan)
- Auto key-health (test key terjadwal)
- Deteksi CLI otomatis + koneksi ke OpenCode & Kilo CLI
- Dashboard monitoring (token, latensi, biaya estimasi)
- Auth dashboard (password + sesi cookie)
- Gateway OpenAI-compatible: `/v1/models`, `/v1/chat/completions`, `/v1/embeddings`

Dokumentasi lengkap (API, environment variable, deploy Docker, dll.) tersedia di repo GitHub: https://github.com/MochRaipanBudiman/Kykloo-Proxy

---

© 2026 Kyklóo Proxy — Lisensi bebas untuk penggunaan pribadi/lokal.
