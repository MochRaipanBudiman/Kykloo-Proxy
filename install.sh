#!/usr/bin/env bash
# install.sh — installer Kyklóo Proxy (Linux/macOS). Dipasang sebagai asset GitHub Release.
# Pakai: ./install.sh          (dari repo, atau release tarball)
#        KYKLOO_VERSION=v0.5.0 ./install.sh   (pakai dari GitHub pada tag tertentu)
set -euo pipefail

REPO="${KYKLOO_REPO:-MochRaipanBudiman/Kykloo-Proxy}"
VERSION="${KYKLOO_VERSION:-}"

# 1) Cek Node.js >= 18
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js tidak ditemukan — install Node.js 18+ dulu: https://nodejs.org" >&2
  exit 1
fi
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "ERROR: butuh Node.js 18+ (terpasang $(node -v))." >&2
  exit 1
fi

# 2) Install global: dari repo lokal (jalankan di dalam repo) atau dari GitHub
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$SRC_DIR/package.json" ] && grep -q '"name": "kykloo"' "$SRC_DIR/package.json"; then
  echo "Install dari repo lokal: $SRC_DIR"
  npm install -g "$SRC_DIR"
else
  SPEC="github:${REPO}"
  if [ -n "$VERSION" ]; then SPEC="${SPEC}#${VERSION}"; fi
  echo "Install dari GitHub: ${SPEC}"
  npm install -g "$SPEC"
fi

# 3) Sanity check
kykloo --version
echo ""
echo "Kykloo Proxy terpasang. Menjalankan:"
echo "  kykloo          # menu interaktif (Dashboard / Terminal / Settings)"
echo "  kykloo --help   # semua flag"
