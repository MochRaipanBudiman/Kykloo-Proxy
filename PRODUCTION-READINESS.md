# PRODUCTION-READINESS.md — Kyklóo v0.1.0

Artefak capability: apa yang harus disiapkan, dikonfigurasi, dan ditambahkan sebelum Kyklóo naik ke production. Sumber: scan repo + hasil `npm run test:prod` (46 PASS, 0 FAIL, 2026-12-29).

## CAPABILITY

Satu proses Express (`server.js`, port 3000) melayani dashboard 3 tab, management API `/api/*`, dan gateway OpenAI-compatible `/v1/*` dengan rotasi key round-robin, failover, streaming SSE, dan meter usage per CLI. Setelah naik ke production, owner menjalankan gateway ini sebagai layanan stabil (Docker atau node + systemd) yang bisa diakses CLI agent mana pun, dengan token per CLI, rate limit, backup otomatis, health check, dan metrics Prometheus.

## CONSTRAINTS (aturan tetap, bukan preferensi)

| Aturan | Sumber |
|---|---|
| Penyimpanan file-based (`pools.json`, `settings.json`, `usage.jsonl`) → **satu instance saja**; jangan jalankan `server.js` dan `proxy.js` bersamaan pada file data yang sama (lost update) | README, `lib/store.js` |
| `pools.json`/`settings.json`/`usage.jsonl` berisi API key & token mentah → wajib di-ignore git (sudah) + akses file dibatasi | `.gitignore`, README |
| Default listen `127.0.0.1`; expose ke publik wajib ubah `HOST` + amankan token | README |
| Validasi config fail-fast: `PORT`/`PROXY_PORT` integer, `PUBLIC_URL` http(s), `SSL_*` berpasangan & file ada | `lib/config.js` |
| Backup otomatis tiap tulis pools/settings: `.bak` + arsip `.bak-<ts>` ter-rotasi (`BACKUP_MAX`, default 5) | `lib/backup.js` |
| Logging tidak pernah mencatat secret (request log tanpa header/body) | `lib/log.js`, test-prod T4 |
| Error gateway bentuk OpenAI `{ error: { message, type, code } }`; error API `{ error }` | `server.js`, `lib/gateway.js` |
| Graceful shutdown: SIGTERM/SIGINT → drain → force-exit 10 detik | test-prod T7b |

## IMPLEMENTATION CONTRACT

### Actor & surface

| Actor | Surface | Catatan production |
|---|---|---|
| CLI agent (OpenCode, Kilo, dll.) | `/v1/models`, `/v1/chat/completions` | Auth Bearer/x-api-key per CLI; rate limit 6000 req/15 mnt |
| Owner/operator (browser) | Dashboard `/` + `/api/*` | Guard origin + rate limit 1000 req/15 mnt; **belum ada autentikasi** |
| Monitoring (Prometheus) | `/metrics`, `/health` | Belum ada autentikasi — batasi akses jaringan |

### States & transitions (sudah diimplementasi)

- First-run: `settings.json` dibuat otomatis dengan peta `tokens` (`default`, `kilo`, `opencode`); file lama hanya `apiToken` → migrasi otomatis.
- Pool: dibuat via Quick Connect / form / API; status key `used` → `cooldownUntil` (401/403/429) → kembali `used`; semua cooldown → `429 all_keys_cooling` + `Retry-After`.
- Usage: append `usage.jsonl` → rotasi ke `.1` saat lewat `USAGE_MAX_BYTES` (20 MB); baris `.1` tidak dihitung di stats.
- Shutdown: SIGTERM → stop terima koneksi → tunggu request → force-exit ≤ 10 detik.

### Checklist wajib sebelum production (konfigurasi)

- [ ] Salin `.env.example` → `.env` (atau `.env.production`); set `NODE_ENV=production`.
- [ ] Putuskan TLS: **langsung** (`SSL_KEY_PATH` + `SSL_CERT_PATH`, fail-fast) atau **reverse proxy** (Caddy/nginx terminasi TLS → `127.0.0.1:3000`).
- [ ] Set `PUBLIC_URL` (URL publik gateway) supaya snippet CLI & `endpointUrl()` benar.
- [ ] Di balik reverse proxy: set `TRUST_PROXY=true` (atau `loopback`/daftar IP) agar rate limit per-klien asli.
- [ ] Putuskan exposed atau lokal: `HOST=0.0.0.0` hanya bila ada proteksi (lihat gap auth di bawah).
- [ ] Putar token default (`POST /api/settings/token`) sebelum expose; token per CLI untuk tiap agent.
- [ ] Grafana (profil monitoring): ganti password default `admin/admin` (via `GF_SECURITY_ADMIN_PASSWORD` / file secret) dan bound port `9090`/`3100` ke `127.0.0.1` bila tidak perlu publik.
- [ ] Backup data: salin berkala `pools.json`, `settings.json`, `usage.jsonl*` keluar host (mis. `./data` volume → cron/restic); `chmod 600` file data.
- [ ] Sesuaikan angka sesuai beban: `RATE_LIMIT_MAX`, `RATE_LIMIT_GATE_MAX`, `COOLDOWN_MS`, `UPSTREAM_TIMEOUT_MS`, `USAGE_MAX_BYTES`.

### Tambahan yang disarankan (belum ada di repo)

- [ ] **Autentikasi management API `/api/*`** — gap terbesar bila `HOST=0.0.0.0`: guard origin hanya menahan browser; request non-browser (curl) bebas, termasuk `GET /api/providers/:id/key` (reveal key mentah). Opsi: (a) middleware token dashboard (`DASHBOARD_TOKEN` env), (b) auth di reverse proxy (Basic/OIDC), (c) tetap `127.0.0.1` + SSH tunnel. Berlaku juga untuk `/metrics`.
- [ ] **Systemd unit** (atau `pm2` ecosystem) untuk deploy tanpa Docker: restart otomatis, `EnvironmentFile`, log ke journald.
- [ ] **Smoke test pasca-deploy**: `curl /health` (harus 200), `curl /v1/models` dengan token, satu chat completion mini.
- [ ] **Rilis image ber-tag**: CI saat ini build image tapi `push: false` — tambahkan push ke GHCR dengan tag versi saat rilis (`v0.1.0`), sesuai RELEASE.md.
- [ ] **Alerting Prometheus** (opsional): rule error rate, `all_keys_cooling`, health `degraded`; provisioning dashboard Grafana (opsional).
- [ ] **Skrip backup/restore volume data** (opsional tapi direkomendasikan).

## NON-GOALS (di luar lane ini)

- Tidak mengubah perilaku routing gateway (round-robin, cooldown, mix/split) — sudah teruji.
- Tidak menambahkan database — file JSON/JSONL adalah keputusan arsitektur v0.1.
- Tidak mendesain multi-tenant / akun user — model produk saat ini single-owner.
- Tidak mengubah matrix CI (Node 20/22).

## OPEN QUESTIONS (blocking / keputusan produk)

1. Target deploy: **Docker compose** (sudah ada) atau **node + systemd** (unit belum ada)? Menentukan urutan kerja.
2. cakupan akses: **single-user lokal/SSH tunnel** atau **tim/publik**? Bila publik, auth `/api/*` jadi wajib sebelum go-live.
3. TLS: langsung di app atau reverse proxy? (Bergantung apakah Caddy/nginx sudah tersedia di host target.)
4. Domain/URL publik untuk `PUBLIC_URL`?
5. Retensi & lokasi backup data (off-host)?
6. Profil monitoring (Prometheus + Grafana) aktif di production atau tidak?

## HANDOFF

- Status: **needs product clarification first** — jawaban pertanyaan 1–3 menentukan sisanya.
- Lane berikutnya: `devops-engineer` / `deployment-patterns` (systemd/compose hardening, image registry), `secure-code-guardian` (auth `/api/*`), `verification-loop` (smoke test pasca-deploy).

## Verifikasi

```bash
npm run test:prod        # production readiness sandbox (health, rate limit, headers, log JSON, TLS, shutdown, backup, metrics, config)
npm test                 # seluruh suite sandbox
curl http://127.0.0.1:3000/health   # pasca-deploy
```
