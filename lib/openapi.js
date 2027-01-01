// lib/openapi.js — OpenAPI 3.0 spec untuk Kyklóo Proxy (v0.5.4+).
// Melayani melalui GET /openapi.json di server.js.
// Semua skema diringtir dari implementasi aktual (server.js + lib/gateway.js).
// Tidak ada perubahan perilaku — spesifikasi ini adalah dokumentasi mesin-baca.

module.exports = {
  openapi: "3.0.3",
  info: {
    title: "Kyklóo Proxy API",
    version: "0.5.4",
    description:
      "Dashboard lokal + gateway OpenAI-compatible untuk rotasi API key round-robin, " +
      "failover otomatis, deteksi CLI, budget pool, dan monitoring pemakaian token. " +
      "Dashboard dan Management API dilindungi password (cookie sesi HMAC). Gateway /v1 " +
      "menggunakan token akses per-CLI dari settings.json.",
  },
  servers: [
    { url: "http://127.0.0.1:27110", description: "Lokal (default)" },
    { url: "https://{host}", description: "Via reverse proxy (Caddy/nginx)", variables: { host: { default: "kykloo.example.com" } } },
  ],
  tags: [
    { name: "auth", description: "Autentikasi dashboard dan sesi" },
    { name: "providers", description: "Manajemen provider (opencode.json)" },
    { name: "pools", description: "Manajemen pool model dan API key" },
    { name: "sources", description: "Sumber model dari agent CLI" },
    { name: "cli", description: "Koneksi CLI dan informasi target" },
    { name: "settings", description: "Pengaturan, harga, dan token" },
    { name: "stats", description: "Statistik pemakaian dan biaya" },
    { name: "update", description: "Notifikasi dan pemasangan update aplikasi (GitHub Releases)" },
    { name: "gateway", description: "Gateway OpenAI-compatible (/v1)" },
    { name: "system", description: "Health check dan metrics" },
  ],
  paths: {
    /* ---------------- system ---------------- */
    "/health": {
      get: {
        tags: ["system"],
        summary: "Health check",
        description: "Cek bahwa pools, settings, dan folder usage terbaca/writable. 200 bila OK, 503 bila degraded.",
        responses: {
          200: { description: "Sehat", content: { "application/json": { schema: { $ref: "#/components/schemas/Health" } } } },
          503: { description: "Degraded", content: { "application/json": { schema: { $ref: "#/components/schemas/Health" } } } },
        },
      },
    },
    "/metrics": {
      get: {
        tags: ["system"],
        summary: "Metrics Prometheus",
        description: "Format teks Prometheus untuk scrape Grafana/Prometheus.",
        responses: {
          200: { description: "Metrics teks", content: { "text/plain": { schema: { type: "string" } } } },
        },
      },
    },
    "/openapi.json": {
      get: {
        tags: ["system"],
        summary: "OpenAPI specification",
        description: "Kembalikan dokumen OpenAPI 3.0 ini dalam bentuk JSON.",
        responses: {
          200: { description: "OpenAPI JSON", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
    /* ---------------- auth ---------------- */
    "/api/auth/status": {
      get: {
        tags: ["auth"],
        summary: "Status autentikasi",
        security: [],
        responses: {
          200: {
            description: "Status",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    configured: { type: "boolean" },
                    authenticated: { type: "boolean" },
                    sessionDays: { type: "integer" },
                    minPasswordLength: { type: "integer" },
                    cookieName: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/auth/setup": {
      post: {
        tags: ["auth"],
        summary: "Setup password pertama kali",
        security: [],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/AuthSetup" } } },
        },
        responses: {
          200: { description: "Password diset dan sesi dibuat" },
          400: { description: "Password terlalu pendek" },
          409: { description: "Password sudah diatur" },
          429: { description: "Terlalu banyak percobaan" },
        },
      },
    },
    "/api/auth/login": {
      post: {
        tags: ["auth"],
        summary: "Masuk ke dashboard",
        security: [],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/AuthLogin" } } },
        },
        responses: {
          200: { description: "Berhasil login, cookie sesi dikirim" },
          401: { description: "Password salah" },
          429: { description: "Terlalu banyak percobaan" },
        },
      },
    },
    "/api/auth/logout": {
      post: {
        tags: ["auth"],
        summary: "Keluar dari dashboard",
        responses: { 200: { description: "Sesi dibatalkan" } },
      },
    },
    "/api/auth/password": {
      put: {
        tags: ["auth"],
        summary: "Ganti password",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["currentPassword", "newPassword"],
                properties: {
                  currentPassword: { type: "string" },
                  newPassword: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          200: { description: "Password diganti, semua sesi lama gugur" },
          401: { description: "Password lama salah" },
          400: { description: "Password baru terlalu pendek" },
          409: { description: "Password belum diatur" },
        },
      },
    },
    /* ---------------- providers ---------------- */
    "/api/providers": {
      get: {
        tags: ["providers"],
        summary: "Daftar provider",
        security: [{ bearerAuth: [] }],
        responses: {
          200: {
            description: "Daftar provider",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    providers: {
                      type: "array",
                      items: { $ref: "#/components/schemas/Provider" },
                    },
                    path: { type: "string" },
                    exists: { type: "boolean" },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        tags: ["providers"],
        summary: "Tambah provider",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ProviderCreate" } } },
        },
        responses: {
          200: { description: "Provider dibuat" },
          400: { description: "Input tidak valid" },
          409: { description: "Nama provider duplikat" },
        },
      },
    },
    "/api/providers/{id}": {
      get: {
        tags: ["providers"],
        summary: "Reveal API key mentah provider",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "id", required: true, schema: { type: "string" }, description: "ID provider" },
        ],
        responses: {
          200: { description: "API key mentah", content: { "application/json": { schema: { $ref: "#/components/schemas/ProviderKey" } } } },
          404: { description: "Provider tidak ditemukan" },
        },
      },
      put: {
        tags: ["providers"],
        summary: "Ubah provider",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "id", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ProviderUpdate" } } },
        },
        responses: { 200: { description: "Provider diubah" }, 404: { description: "Tidak ditemukan" } },
      },
      delete: {
        tags: ["providers"],
        summary: "Hapus provider",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "id", required: true, schema: { type: "string" } },
        ],
        responses: { 200: { description: "Provider dihapus" }, 404: { description: "Tidak ditemukan" } },
      },
    },
    /* ---------------- pools ---------------- */
    "/api/pools": {
      get: {
        tags: ["pools"],
        summary: "Daftar semua pool + status key",
        security: [{ bearerAuth: [] }],
        responses: {
          200: {
            description: "Daftar pool",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Pools" } } },
          },
        },
      },
      post: {
        tags: ["pools"],
        summary: "Buat pool baru",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/PoolCreate" } } },
        },
        responses: {
          200: { description: "Pool dibuat", content: { "application/json": { schema: { $ref: "#/components/schemas/PoolResult" } } } },
          400: { description: "Input tidak valid" },
          409: { description: "Pool sudah ada" },
        },
      },
    },
    "/api/pools/{name}": {
      put: {
        tags: ["pools"],
        summary: "Ubah pool",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "name", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/PoolUpdate" } } },
        },
        responses: {
          200: { description: "Pool diubah", content: { "application/json": { schema: { $ref: "#/components/schemas/PoolResult" } } } },
          400: { description: "Input tidak valid" },
          404: { description: "Pool tidak ditemukan" },
        },
      },
      delete: {
        tags: ["pools"],
        summary: "Hapus pool",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "name", required: true, schema: { type: "string" } },
        ],
        responses: { 200: { description: "Pool dihapus" }, 404: { description: "Tidak ditemukan" } },
      },
    },
    "/api/pools/{name}/models": {
      post: {
        tags: ["pools"],
        summary: "Tambah model ke pool",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "name", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/PoolModelAdd" } } },
        },
        responses: {
          200: { description: "Model ditambahkan" },
          400: { description: "Input tidak valid" },
          404: { description: "Pool tidak ditemukan" },
          409: { description: "Model id duplikat" },
        },
      },
    },
    "/api/pools/{name}/models/{id}": {
      delete: {
        tags: ["pools"],
        summary: "Hapus satu model dari pool",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "name", required: true, schema: { type: "string" } },
          { in: "path", name: "id", required: true, schema: { type: "string" } },
        ],
        responses: {
          200: { description: "Model dihapus" },
          400: { description: "Model terakhir tidak boleh dihapus" },
          404: { description: "Pool atau model tidak ditemukan" },
        },
      },
    },
    "/api/pools/{name}/keys": {
      put: {
        tags: ["pools"],
        summary: "Ganti daftar key pool",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "name", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/PoolKeysReplace" } } },
        },
        responses: {
          200: { description: "Key diganti" },
          400: { description: "Input tidak valid" },
          404: { description: "Pool tidak ditemukan" },
        },
      },
      post: {
        tags: ["pools"],
        summary: "Tambah satu key ke pool",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "name", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/PoolKeyAdd" } } },
        },
        responses: {
          200: { description: "Key ditambahkan" },
          400: { description: "Key kosong" },
          404: { description: "Pool tidak ditemukan" },
          409: { description: "Key duplikat" },
        },
      },
    },
    "/api/pools/{name}/keys/{index}": {
      delete: {
        tags: ["pools"],
        summary: "Hapus key berdasarkan index",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "name", required: true, schema: { type: "string" } },
          { in: "path", name: "index", required: true, schema: { type: "integer" } },
        ],
        responses: {
          200: { description: "Key dihapus" },
          404: { description: "Pool atau key tidak ditemukan" },
        },
      },
    },
    "/api/pools/{name}/keys/{index}/reset": {
      post: {
        tags: ["pools"],
        summary: "Reset status key (used/cooldown/error)",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "name", required: true, schema: { type: "string" } },
          { in: "path", name: "index", required: true, schema: { type: "integer" } },
        ],
        responses: { 200: { description: "Key direset" }, 404: { description: "Tidak ditemukan" } },
      },
    },
    "/api/pools/{name}/test": {
      post: {
        tags: ["pools"],
        summary: "Test semua key atau satu key pool via GET /models upstream",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "name", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/PoolTest" } } },
        },
        responses: { 200: { description: "Hasil test per key" }, 400: { description: "Pool belum punya key/baseURL" }, 404: { description: "Pool tidak ditemukan" } },
      },
    },
    /* ---------------- export / import ---------------- */
    "/api/export": {
      get: {
        tags: ["pools"],
        summary: "Export semua pool sebagai JSON",
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: "Data pool terexport", content: { "application/json": { schema: { $ref: "#/components/schemas/Export" } } } } },
      },
    },
    "/api/import": {
      post: {
        tags: ["pools"],
        summary: "Import pool dari JSON",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/Import" } } },
        },
        responses: {
          200: { description: "Hasil import", content: { "application/json": { schema: { $ref: "#/components/schemas/ImportResult" } } } },
          400: { description: "Format import tidak dikenal" },
        },
      },
    },
    /* ---------------- quick connect ---------------- */
    "/api/quick-connect": {
      get: {
        tags: ["pools"],
        summary: "Daftar preset provider untuk Quick Connect",
        security: [{ bearerAuth: [] }],
        responses: {
          200: {
            description: "Daftar preset",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    presets: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          id: { type: "string" },
                          label: { type: "string" },
                          baseURL: { type: "string" },
                          models: { type: "array", items: { type: "string" } },
                          icon: { type: "string" },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        tags: ["pools"],
        summary: "Buat pool dari preset Quick Connect",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/QuickConnect" } } },
        },
        responses: {
          200: { description: "Pool dibuat", content: { "application/json": { schema: { $ref: "#/components/schemas/PoolResult" } } } },
          400: { description: "Input tidak valid" },
          404: { description: "Preset tidak dikenal" },
          409: { description: "Pool duplikat" },
        },
      },
    },
    /* ---------------- upstream test / model discovery ---------------- */
    "/api/fetch-models": {
      post: {
        tags: ["sources"],
        summary: "Ambil daftar model dari upstream /models",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/FetchModels" } } },
        },
        responses: {
          200: { description: "Daftar model", content: { "application/json": { schema: { $ref: "#/components/schemas/FetchModelsResult" } } } },
          400: { description: "Base URL tidak valid" },
          502: { description: "Gagal mengambil model" },
        },
      },
    },
    /* ---------------- sources ---------------- */
    "/api/sources": {
      get: {
        tags: ["sources"],
        summary: "Daftar agent CLI sumber model",
        security: [{ bearerAuth: [] }],
        responses: {
          200: {
            description: "Daftar sumber",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    sources: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          id: { type: "string" },
                          label: { type: "string" },
                          kind: { type: "string" },
                          defaultBaseURL: { type: "string" },
                          defaultModels: { type: "array", items: { type: "string" } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/sources/{id}/provision": {
      post: {
        tags: ["sources"],
        summary: "Buat pool otomatis dari defaultModels sumber",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "id", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/Provision" } } },
        },
        responses: {
          200: { description: "Pool provisioned", content: { "application/json": { schema: { $ref: "#/components/schemas/ProvisionResult" } } } },
          400: { description: "Sumber bukan model source atau tidak ada model" },
          404: { description: "Sumber tidak dikenal" },
        },
      },
    },
    "/api/model-sources": {
      get: {
        tags: ["sources"],
        summary: "Daftar terpadu opsi \"Ambil model dari\" (provider + CLI terinstal)",
        security: [{ bearerAuth: [] }],
        responses: {
          200: {
            description: "Daftar sumber model",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    providers: { type: "array", items: { $ref: "#/components/schemas/Provider" } },
                    clis: { type: "array" },
                    configPath: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/model-sources/models": {
      post: {
        tags: ["sources"],
        summary: "Daftar model per sumber (provider /models live atau CLI defaultModels)",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ModelSourcesModels" } } },
        },
        responses: { 200: { description: "Daftar model per sumber" }, 400: { description: "kind/id wajib diisi" }, 404: { description: "Sumber tidak ditemukan" } },
      },
    },
    /* ---------------- cli ---------------- */
    "/api/cli-info": {
      get: {
        tags: ["cli"],
        summary: "Endpoint, token default, peta tokens, daftar pool, status target CLI",
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: "Info CLI", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
    "/api/connect/{target}": {
      post: {
        tags: ["cli"],
        summary: "Tulis provider kykloo-router ke config kilo/opencode",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "target", required: true, schema: { type: "string", enum: ["kilo", "opencode"] } },
        ],
        responses: { 200: { description: "Config ditulis" }, 400: { description: "Target tidak valid" } },
      },
      delete: {
        tags: ["cli"],
        summary: "Hapus provider kykloo-router dari config target",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "target", required: true, schema: { type: "string", enum: ["kilo", "opencode"] } },
        ],
        responses: { 200: { description: "Provider dihapus" }, 400: { description: "Target tidak valid" } },
      },
    },
    "/api/clients": {
      get: {
        tags: ["cli"],
        summary: "Hasil deteksi CLI dan router lokal",
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: "Deteksi CLI", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
    "/api/clients/scan": {
      post: {
        tags: ["cli"],
        summary: "Paksa scan ulang CLI dan router",
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: "Scan dipaksa" } },
      },
    },
    /* ---------------- settings ---------------- */
    "/api/settings/token": {
      post: {
        tags: ["settings"],
        summary: "Putar token akses /v1",
        security: [{ bearerAuth: [] }],
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/TokenRotate" } } },
        },
        responses: { 200: { description: "Token diputar", content: { "application/json": { schema: { $ref: "#/components/schemas/TokenRotateResult" } } } } },
      },
    },
    "/api/settings/pricing": {
      get: {
        tags: ["settings"],
        summary: "Peta harga model (USD per 1M token)",
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: "Peta harga", content: { "application/json": { schema: { $ref: "#/components/schemas/Pricing" } } } } },
      },
      put: {
        tags: ["settings"],
        summary: "Set harga model",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/PricingSet" } } },
        },
        responses: { 200: { description: "Harga disimpan" } },
      },
    },
    /* ---------------- stats ---------------- */
    "/api/stats": {
      get: {
        tags: ["stats"],
        summary: "Statistik pemakaian (range today/24h/7d/30d/all)",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "query", name: "range", schema: { type: "string", enum: ["today", "24h", "7d", "30d", "all"], default: "today" } },
        ],
        responses: {
          200: {
            description: "Statistik",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    totals: { type: "object" },
                    buckets: { type: "array" },
                    byPool: { type: "object" },
                    byClient: { type: "object" },
                    recent: { type: "array" },
                  },
                },
              },
            },
          },
        },
      },
    },
    /* ---------------- update aplikasi ---------------- */
    "/api/update": {
      get: {
        tags: ["update"],
        summary: "Status update aplikasi",
        description: "Versi terpasang, rilis terbaru dari GitHub Releases, status pengecekan, dan progres update terakhir.",
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: "Status update", content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateState" } } } },
          401: { description: "Belum login" },
        },
      },
    },
    "/api/update/status": {
      get: {
        tags: ["update"],
        summary: "Status update (alias /api/update)",
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: "Status update", content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateState" } } } },
          401: { description: "Belum login" },
        },
      },
    },
    "/api/update/check": {
      post: {
        tags: ["update"],
        summary: "Cek rilis terbaru sekarang",
        description: "Cek manual ke GitHub Releases (di-throttle; 429 bila terlalu sering).",
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: "Hasil pengecekan", content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateState" } } } },
          401: { description: "Belum login" },
          429: { description: "Cek terlalu sering (throttled)" },
        },
      },
    },
    "/api/update/apply": {
      post: {
        tags: ["update"],
        summary: "Pasang update terbaru",
        description: "Unduh rilis, pasang file secara atomik sambil melindungi data user (pools/settings/usage/.env), lalu restart server. Respons 202; progres lewat /api/update/status atau SSE /api/update/events.",
        security: [{ bearerAuth: [] }],
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateApplyRequest" } } },
        },
        responses: {
          202: { description: "Update diterima dan berjalan di background" },
          401: { description: "Belum login" },
          409: { description: "Update sedang berjalan, tidak ada update, atau pengecekan dinonaktifkan" },
        },
      },
    },
    "/api/update/events": {
      get: {
        tags: ["update"],
        summary: "Stream SSE status update",
        description: "Server-Sent Events (event: update) berisi snapshot status update setiap kali berubah.",
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: "Stream SSE", content: { "text/event-stream": { schema: { type: "string" } } } },
          401: { description: "Belum login" },
        },
      },
    },
    /* ---------------- gateway ---------------- */
    "/v1/models": {
      get: {
        tags: ["gateway"],
        summary: "Daftar model tersedia (nama pool + <pool>:<modelId>)",
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        responses: {
          200: {
            description: "Daftar model OpenAI",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    object: { type: "string", example: "list" },
                    data: {
                      type: "array",
                      items: { $ref: "#/components/schemas/ModelObject" },
                    },
                  },
                },
              },
            },
          },
          401: { description: "Token tidak valid" },
        },
      },
    },
    "/v1/chat/completions": {
      post: {
        tags: ["gateway"],
        summary: "Chat completions OpenAI-compatible",
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ChatRequest" } } },
        },
        responses: {
          200: { description: "Chat completion", content: { "application/json": { schema: { type: "object" } }, "text/event-stream": { schema: { type: "string" } } } },
          400: { description: "Input tidak valid" },
          401: { description: "Token tidak valid" },
          404: { description: "Pool/model tidak ditemukan" },
          429: { description: "Semua key cooldown atau budget terlampaui" },
          502: { description: "Upstream gagal" },
        },
      },
    },
    "/v1/embeddings": {
      post: {
        tags: ["gateway"],
        summary: "Embeddings OpenAI-compatible",
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/EmbeddingRequest" } } },
        },
        responses: {
          200: { description: "Embedding response", content: { "application/json": { schema: { type: "object" } } } },
          400: { description: "Input tidak valid" },
          401: { description: "Token tidak valid" },
          404: { description: "Pool/model tidak ditemukan" },
          429: { description: "Semua key cooldown atau budget terlampaui" },
          502: { description: "Upstream gagal" },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "token",
        description: "Token akses dashboard/gateway dari settings.json (tokens.default, tokens.kilo, tokens.opencode, atau apiToken)",
      },
      apiKeyAuth: {
        type: "apiKey",
        in: "header",
        name: "x-api-key",
        description: "Alternatif Authorization: Bearer — kirim token sebagai x-api-key header",
      },
    },
    schemas: {
      Health: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "degraded"] },
          app: { type: "string", example: "kykloo" },
          version: { type: "string", example: "0.5.4" },
          uptime: { type: "integer" },
          timestamp: { type: "string", format: "date-time" },
          checks: { type: "object" },
        },
      },
      AuthSetup: {
        type: "object",
        required: ["password"],
        properties: { password: { type: "string", minLength: 8 } },
      },
      AuthLogin: {
        type: "object",
        required: ["password"],
        properties: { password: { type: "string" } },
      },
      Provider: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          baseURL: { type: "string" },
          hasApiKey: { type: "boolean" },
          apiKeyMasked: { type: "string" },
          models: { type: "array", items: { type: "string" } },
        },
      },
      ProviderCreate: {
        type: "object",
        required: ["name", "baseURL", "apiKey"],
        properties: {
          name: { type: "string" },
          baseURL: { type: "string" },
          apiKey: { type: "string" },
          model: { type: "string", default: "qwen/qwen4-35b-a3b-uncensored" },
        },
      },
      ProviderKey: {
        type: "object",
        properties: { id: { type: "string" }, apiKey: { type: "string" } },
      },
      ProviderUpdate: {
        type: "object",
        properties: {
          name: { type: "string" },
          baseURL: { type: "string" },
          apiKey: { type: "string" },
        },
      },
      Pools: {
        type: "object",
        properties: { pools: { type: "object" } },
      },
      PoolCreate: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", maxLength: 120 },
          baseURL: { type: "string" },
          model: { type: "string" },
          type: { type: "string", enum: ["single", "mix", "split"], default: "single" },
          source: { type: "string" },
          keys: { type: "array", items: { $ref: "#/components/schemas/Key" } },
          models: { type: "array", items: { $ref: "#/components/schemas/ModelEntry" } },
          budget: { $ref: "#/components/schemas/Budget" },
          split: { $ref: "#/components/schemas/Split" },
        },
      },
      PoolUpdate: {
        type: "object",
        properties: {
          baseURL: { type: "string" },
          model: { type: "string" },
          type: { type: "string", enum: ["single", "mix", "split"] },
          source: { type: "string" },
          keys: { type: "array", items: { $ref: "#/components/schemas/Key" } },
          models: { type: "array", items: { $ref: "#/components/schemas/ModelEntry" } },
          budget: { $ref: "#/components/schemas/Budget" },
          split: { $ref: "#/components/schemas/Split" },
        },
      },
      PoolResult: {
        type: "object",
        properties: { ok: { type: "boolean" }, pool: { type: "object" } },
      },
      PoolModelAdd: {
        type: "object",
        properties: {
          model: { type: "string" },
          id: { type: "string" },
          baseURL: { type: "string" },
        },
      },
      PoolKeysReplace: {
        type: "object",
        required: ["keys"],
        properties: { keys: { type: "array", items: { $ref: "#/components/schemas/Key" } } },
      },
      PoolKeyAdd: {
        type: "object",
        required: ["key"],
        properties: { key: { type: "string" }, value: { type: "string" } },
      },
      PoolTest: {
        type: "object",
        properties: { index: { type: "integer" } },
      },
      Key: {
        type: "object",
        properties: {
          value: { type: "string" },
          model: { type: "string" },
          baseURL: { type: "string" },
          source: { type: "string" },
          used: { type: "integer" },
          cooldownUntil: { type: "integer" },
          lastError: { type: "string" },
          lastUsedAt: { type: "integer" },
          lastTestedAt: { type: "integer" },
          addedAt: { type: "integer" },
        },
      },
      ModelEntry: {
        type: "object",
        properties: { id: { type: "string" }, model: { type: "string" }, baseURL: { type: "string" } },
      },
      Budget: {
        type: "object",
        properties: {
          limit: { type: "number" },
          period: { type: "string", enum: ["daily", "monthly"], default: "monthly" },
          currency: { type: "string", default: "USD" },
        },
      },
      Split: {
        type: "object",
        properties: {
          strategy: { type: "string", enum: ["parallel", "decompose"], default: "parallel" },
          planner: { type: "object" },
          merge: { type: "object" },
          retry: { type: "integer", minimum: 0, maximum: 5, default: 1 },
        },
      },
      Export: {
        type: "object",
        properties: {
          app: { type: "string" },
          version: { type: "integer" },
          exportedAt: { type: "string", format: "date-time" },
          pools: { type: "object" },
        },
      },
      Import: {
        type: "object",
        description: '{ "pools": { "nama": { ... } } }, array pool, atau satu objek pool',
      },
      ImportResult: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          added: { type: "array", items: { type: "string" } },
          updated: { type: "array", items: { type: "string" } },
          invalid: { type: "array" },
          total: { type: "integer" },
        },
      },
      QuickConnect: {
        type: "object",
        required: ["presetId", "apiKey"],
        properties: {
          presetId: { type: "string" },
          apiKey: { type: "string" },
          model: { type: "string" },
          poolName: { type: "string" },
        },
      },
      FetchModels: {
        type: "object",
        required: ["baseURL"],
        properties: {
          baseURL: { type: "string" },
          keys: { type: "array", items: { type: "string" } },
          apiKey: { type: "string" },
        },
      },
      FetchModelsResult: {
        type: "object",
        properties: { ok: { type: "boolean" }, models: { type: "array", items: { type: "string" } }, count: { type: "integer" } },
      },
      Provision: {
        type: "object",
        properties: {
          models: { type: "array", items: { type: "string" } },
          baseURL: { type: "string" },
          apiKey: { type: "string" },
        },
      },
      ProvisionResult: {
        type: "object",
        properties: { ok: { type: "boolean" }, source: { type: "string" }, baseURL: { type: "string" }, created: { type: "array" } },
      },
      ModelSourcesModels: {
        type: "object",
        required: ["kind", "id"],
        properties: { kind: { type: "string", enum: ["provider", "cli"] }, id: { type: "string" } },
      },
      TokenRotate: {
        type: "object",
        properties: { client: { type: "string", enum: ["default", "kilo", "opencode"] } },
      },
      TokenRotateResult: {
        type: "object",
        properties: { ok: { type: "boolean" }, client: { type: "string" }, token: { type: "string" }, tokens: { type: "object" } },
      },
      Pricing: {
        type: "object",
        properties: { ok: { type: "boolean" }, pricing: { type: "object" } },
      },
      PricingSet: {
        type: "object",
        required: ["pricing"],
        properties: {
          pricing: {
            type: "object",
            additionalProperties: { oneOf: [{ type: "number" }, { type: "object", properties: { prompt: { type: "number" }, completion: { type: "number" } } }] },
          },
        },
      },
      UpdateState: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          currentVersion: { type: "string" },
          latestVersion: { type: "string", nullable: true },
          updateAvailable: { type: "boolean" },
          release: {
            type: "object",
            nullable: true,
            properties: {
              tag: { type: "string" },
              version: { type: "string" },
              name: { type: "string" },
              url: { type: "string" },
              publishedAt: { type: "string", nullable: true },
              tarballUrl: { type: "string" },
              body: { type: "string" },
            },
          },
          checkedAt: { type: "string", nullable: true },
          checking: { type: "boolean" },
          error: { type: "string", nullable: true },
          apply: {
            type: "object",
            properties: {
              status: { type: "string", enum: ["idle", "downloading", "extracting", "applying", "restarting", "done", "error"] },
              version: { type: "string", nullable: true },
              message: { type: "string" },
              error: { type: "string", nullable: true },
              startedAt: { type: "string", nullable: true },
              updatedAt: { type: "string", nullable: true },
            },
          },
          lastApply: { type: "object", nullable: true },
        },
      },
      UpdateApplyRequest: {
        type: "object",
        properties: { version: { type: "string", description: "Versi target (opsional; harus sama dengan rilis terbaru)" } },
      },
      ModelObject: {
        type: "object",
        properties: {
          id: { type: "string" },
          object: { type: "string", example: "model" },
          created: { type: "integer" },
          owned_by: { type: "string" },
          type: { type: "string" },
          source: { type: "string" },
          keys: { type: "integer" },
          active_keys: { type: "integer" },
          upstream_model: { type: "string" },
          model_ids: { type: "array", items: { type: "string" } },
        },
      },
      ChatRequest: {
        type: "object",
        required: ["model", "messages"],
        properties: {
          model: { type: "string", description: "Nama pool atau \"<pool>:<modelId>\"" },
          messages: { type: "array" },
          stream: { type: "boolean" },
          temperature: { type: "number" },
          max_tokens: { type: "integer" },
          stream_options: { type: "object" },
        },
      },
      EmbeddingRequest: {
        type: "object",
        required: ["model", "input"],
        properties: {
          model: { type: "string", description: "Nama pool atau \"<pool>:<modelId>\"" },
          input: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
        },
      },
    },
  },
};
