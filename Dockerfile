# Dockerfile — Kyklóo production image (multi-stage, zero-dep di luar express).
# Stage 1: pasang dependensi produksi saja.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Stage 2: image runner minimum — non-root, healthcheck via node (alpine punya
# busybox wget tapi node lebih konsisten dengan app-nya sendiri).
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production

RUN addgroup -g 1001 -S appgroup && adduser -S appuser -u 1001

COPY --from=deps /app/node_modules ./node_modules
COPY server.js proxy.js package.json ./
COPY lib ./lib
COPY public ./public

# Data lokal (pools/settings/usage) ditaruh di /app/data — writable oleh appuser,
# di-mount sebagai volume di docker-compose supaya data bertahan antar restart.
RUN mkdir -p /app/data && chown -R appuser:appgroup /app/data

USER appuser

# Default container: listen di semua interface supaya port mapping works.
ENV HOST=0.0.0.0 \
    PORT=27110 \
    POOLS_PATH=/app/data/pools.json \
    SETTINGS_PATH=/app/data/settings.json \
    USAGE_PATH=/app/data/usage.jsonl

EXPOSE 27110

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:27110/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]