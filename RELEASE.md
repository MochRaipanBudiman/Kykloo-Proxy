# Catatan Rilis — Kykloo-update

Salinan rilis **Kyklóo v0.1.0** — bersih, tanpa konfigurasi tersimpan dan tanpa rahasia owner.
Dashboard lokal + gateway OpenAI-compatible: pool API key per model dengan rotasi round-robin,
cooldown otomatis, failover, streaming SSE, dan meter usage per CLI.

## Isi salinan

| Bagian | Isi |
|---|---|
| Source | `server.js`, `proxy.js`, `lib/` (11 modul: gateway, store, settings, usage, clients, config, log, ratelimit, security, metrics, backup) |
| UI | `public/index.html` (3 tab: Models & Keys, Pakai di CLI, Monitoring) + font self-host |
| Test | `test/` — sandbox backend (unit, app, proxy, quick-connect, production) + UI headless |
| Deploy | `Dockerfile`, `docker-compose.yml` (+ profil monitoring Prometheus/Grafana), `deploy/prometheus.yml` |
| CI | `.github/workflows/ci.yml` (matrix Node 20/22 + docker build) |
| Template konfigurasi | `.env.example`, `pools.example.json` |

## Cara menjalankan

```bash
npm install
npm start        # → http://127.0.0.1:3000
```

Butuh Node.js >= 18. Dokumentasi lengkap (API, env, snippet CLI, monitoring): `README.md`.
Struktur proyek & konvensi: `AGENTS.md`.

## Yang harus diisi owner

1. **API key** per provider — lewat dashboard Quick Connect (klik preset → isi key → pool jadi),
   atau tulis `pools.json` meniru `pools.example.json`.
2. **Opsional** — salin `.env.example` → `.env` untuk `PORT`, `PUBLIC_URL`, TLS (`SSL_KEY_PATH`/`SSL_CERT_PATH`),
   rate limit, dan setelan lain (semua punya default yang listed di README).

## Yang TIDAK ikut dalam salinan ini

- Konfigurasi tersimpan & rahasia: `API KEY.txt`, `.env`, `pools.json`, `settings.json`,
  `usage.jsonl`, `server.log`, `*.bak` — semuanya dibuat ulang otomatis saat first-run.
- `node_modules/` (fresh `npm install`) dan `.git` lama (riwayat lengkap tetap di folder `Kyklóo` asli).

## Update rilis berikutnya

Folder ini adalah repo git bersih. Commit perubahan dan tag tiap rilis, misalnya:

```bash
git add -A && git commit -m "release: v0.2.0 — <isi perubahan>"
git tag v0.2.0
```

Sebelum packaging (zip/tag) rilis berikutnya, bersihkan artefak runtime first-run:

```bash
rm -f settings.json pools.json usage.jsonl *.bak *.bak-* *.corrupt-* *.tmp-*
```

File ini dibuat ulang otomatis saat first-run, dan `.gitignore` sudah ikut sehingga tidak akan ter-commit.