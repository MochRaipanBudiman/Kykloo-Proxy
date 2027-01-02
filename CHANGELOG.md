# CHANGELOG — Kyklóo Proxy

## [v0.1.1] — 2027-01-02

Patch UI/UX: redesign dashboard ke gaya minimalis modern (desktop-first), tanpa perubahan backend, API, maupun format file data user.

### Diubah
- **Tema visual** — design tokens baru (`--bg`, `--panel`, `--cyan #2ee6b8`, skala radius & shadow); latar grid pattern diganti glow radial halus; sidebar pill-style dengan indikator aktif cyan lembut.
- **Tombol seragam** — semua varian (`.btn`, `.primary`, `.ghost`, `.danger`, `.danger-solid`, `.sm`, `.full`, `.icon-btn`) diseragamkan: font sans, radius konsisten, hover/transisi halus, primary dengan glow cyan subtil.
- **Kartu pool/provider/key** — border bersih + hover shadow (garis aksen kiri dihapus), chip berbentuk pill, key-item lebih rapi.
- **Monitoring / Analytics** — KPI grid seimbang (`minmax(240px,1fr)` sehingga tidak ada kartu yatim), chart token/biaya, routing map, dan section collapsible diselaraskan ke tema baru.
- **Empty state** — glyph teks (`◈`, `!`, `✧`, `⌕`) diganti ikon SVG inline konsisten lewat helper `svgIcon()` di seluruh halaman.
- **Quick Connect** — default minimized (collapsed) dengan tombol "Buka/Tutup"; status in-memory, reset tiap reload dashboard (konsisten dengan konvensi pool cards).
- **Form Provider Baru & Model Pool Baru** — selalu tampil sebagai rail kanan sticky (`--drawer-w: 340px`) mulai lebar ≥1024px; tombol pemicu khusus mobile dihapus.
- **Mobile dihapus** — bottom-nav & bottom-sheet dibuang; layout desktop-only. Media query yang tersisa hanya merapikan grid di layar sempit.
- **Detail kecil** — custom scrollbar tipis menyatu tema gelap, `::selection` cyan-soft, hierarki tipografi dipertegas (pane-head 21px vs card-title 16px), pindah tab auto-scroll ke atas.

### Diperbaiki
- **Update gagal: "data konfigurasi berubah saat update — dipulihkan otomatis: kykloo.log"** — file runtime volatil (`*.log`, `*.pid`, lock update, dan file hasil update) tidak lagi ikut diverifikasi checksum saat update. Server terus menulis log selama update berjalan, sehingga checksum `kykloo.log` berubah antara backup dan verifikasi dan update ditolak (`PROTECTED_CHANGED`). File-file ini tetap **tidak pernah ditimpa** rilis (masih dilindungi `isProtectedRel`); hanya verifikasi checksum yang dikecualikan.
- Data user sesungguhnya (`pools.json`, `settings.json`, `usage.jsonl`, `.env`, `*.bak*`) **tetap diverifikasi byte-identical** sebelum dan sesudah pemasangan file — perlindungan tidak berkurang.
- **Catatan upgrade dari versi lama** — updater yang menjalankan update adalah kode versi yang sedang terpasang. Bila update dashboard gagal dengan pesan di atas, jalankan sekali dari terminal: `kykloo update` (menghentikan server lebih dulu sehingga `kykloo.log` tidak berubah selama update, lalu menyalakan server kembali).

### Kompatibilitas Data
- Tidak ada perubahan skema/format `pools.json`, `settings.json`, `usage.jsonl`, atau `.env` — versi lama tetap bisa dibaca tanpa migrasi.
- Perubahan UI terbatas pada `public/styles.css`, `public/index.html`, `public/app.js` (rendering/UI saja); endpoint API, logika rotasi key, failover, dan cooldown tidak disentuh. `lib/update.js` hanya diperbaiki untuk mengecualikan verifikasi checksum file runtime volatil (log/pid/lock) — tidak ada perubahan cara data user dilindungi.
- Jalur update (curl installer, `lib/update.js`, Docker, npm) tetap melindungi file data user via `PROTECTED_BASENAMES` + `protectedRelSet` — data pengguna tidak akan tertimpa saat upgrade dari v0.1.0 ke v0.1.1.

### Verifikasi
- `npm test` lulus penuh (654 PASS, 0 FAIL) termasuk `test-update` (121 PASS) yang menguji proteksi data user, kompatibilitas JSON lintas versi, serta regresi log volatil saat update (`U6b`).
- Test unit `U4g–U4i` untuk `isVolatileRel` (log/pid/lock volatil; pools/settings/usage/.env/package.json tidak).
- Screenshot headless Chrome 5 tab + login page sudah diverifikasi visual.

---

## [v0.1.0] — 2027-01-02

Rilis pertama Kyklóo Proxy.

### Ditambahkan
- **Pool minimize/fullsize** — kartu pool default collapsed (minimize), klik card-head untuk expand/collapse detail pool.
- **Routing map CLI filter** — hanya tampilkan CLI target terhubung (`connected=true`) dan CLI yang punya riwayat pemakaian, bukan CLI dikenal secara otomatis.
- **Port fallback auto-increment** — bila port utama sibuk, otomatis coba port berikutnya (`+1`, `+2`, ...) sampai ditemukan yang bebas; launcher mendeteksi port aktif dari PID file.
- **CI/CD GitHub Actions** — `ci.yml` (`npm test` pada push/PR) dan `release.yml` (rilis otomatis saat tag `v*` dipush).

### Diubah
- Format nama release GitHub: `Kyklóo Proxy v0.1.0` (single `v`, konsisten dengan tag).