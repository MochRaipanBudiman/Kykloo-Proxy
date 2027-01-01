# CHANGELOG — Kyklóo Proxy

## [v0.1.0] — 2027-01-02

Rilis pertama Kyklóo Proxy.

### Ditambahkan
- **Pool minimize/fullsize** — kartu pool default collapsed (minimize), klik card-head untuk expand/collapse detail pool.
- **Routing map CLI filter** — hanya tampilkan CLI target terhubung (`connected=true`) dan CLI yang punya riwayat pemakaian, bukan CLI dikenal secara otomatis.
- **Port fallback auto-increment** — bila port utama sibuk, otomatis coba port berikutnya (`+1`, `+2`, ...) sampai ditemukan yang bebas; launcher mendeteksi port aktif dari PID file.
- **CI/CD GitHub Actions** — `ci.yml` (`npm test` pada push/PR) dan `release.yml` (rilis otomatis saat tag `v*` dipush).

### Diubah
- Format nama release GitHub: `Kyklóo Proxy v0.1.0` (single `v`, konsisten dengan tag).