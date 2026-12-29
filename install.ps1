# install.ps1 — installer Kyklóo Proxy (Windows). Dipasang sebagai asset GitHub Release.
# Pakai: .\install.ps1   (dari repo, atau release tarball)
#        $env:KYKLOO_VERSION="v0.5.0"; .\install.ps1   (pakai dari GitHub pada tag tertentu)
$ErrorActionPreference = "Stop"

$Repo = if ($env:KYKLOO_REPO) { $env:KYKLOO_REPO } else { "MochRaipanBudiman/Kykloo-Proxy" }
$Version = $env:KYKLOO_VERSION

# 1) Cek Node.js >= 18
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js tidak ditemukan — install Node.js 18+ dulu: https://nodejs.org"
  exit 1
}
$major = [int](node -p "process.versions.node.split('.')[0]")
if ($major -lt 18) {
  Write-Error "Butuh Node.js 18+ (terpasang $(node -v))."
  exit 1
}

# 2) Install global: dari repo lokal (jalankan di dalam repo) atau dari GitHub
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ((Test-Path "$ScriptDir\package.json") -and ((Get-Content "$ScriptDir\package.json" -Raw) -match '"name":\s*"kykloo"')) {
  Write-Host "Install dari repo lokal: $ScriptDir"
  npm install -g $ScriptDir
} else {
  $spec = "github:$Repo"
  if ($Version) { $spec += "#$Version" }
  Write-Host "Install dari GitHub: $spec"
  npm install -g $spec
}

# 3) Sanity check
kykloo --version
Write-Host ""
Write-Host "Kykloo Proxy terpasang. Menjalankan:"
Write-Host "  kykloo         # menu interaktif (Dashboard / Terminal / Settings)"
Write-Host "  kykloo --help  # semua flag"
