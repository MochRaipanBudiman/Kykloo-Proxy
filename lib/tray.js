// lib/tray.js — system tray desktop (systray2) dengan degradasi anggun.
// Headless / tanpa tray host (Docker, SSH) → createTray mengembalikan { ok:false, reason }
// dan pemanggil lanjut tanpa tray (server/Docker mode tidak bergantung tray).
const fs = require('fs');
const os = require('os');
const path = require('path');

function defaultIconPath(platform) {
  const name = (platform || os.platform()) === 'win32' ? 'kykloo-tray.ico' : 'kykloo-tray.png';
  return path.join(__dirname, '..', 'public', name);
}

// systray2 mengekspor { default: SysTray } (hasil transpile TS), bukan constructor langsung.
// Tetap dukung bentuk lama (module.exports = SysTray) dan injeksi test lewat opts.systray.
function resolveSysTray(mod) {
  if (!mod) return null;
  if (typeof mod === 'function') return mod;
  if (typeof mod.default === 'function') return mod.default;
  if (typeof mod.SysTray === 'function') return mod.SysTray;
  return null;
}

// Lingkungan tanpa display di Linux tidak punya tray host; jangan coba start binary.
function headlessReason(env = process.env, platform = os.platform()) {
  if (platform !== 'linux') return '';
  if (!env || (!env.DISPLAY && !env.WAYLAND_DISPLAY)) return 'lingkungan headless (tanpa DISPLAY/WAYLAND_DISPLAY)';
  return '';
}

// Binary tray dari paket systray2 kadang terpasang tanpa bit executable (mode 664).
// systray2 memanggil fs.chmod(path, '+x') yang melempar TypeError dan diabaikan,
// sehingga spawn berakhir EACCES. Pastikan izin executable di sini.
function ensureTrayBinaryExecutable(platform = os.platform()) {
  if (platform === 'win32') return '';
  const binName = platform === 'darwin' ? 'tray_darwin_release' : 'tray_linux_release';
  try {
    const modDir = path.dirname(require.resolve('systray2'));
    const binPath = path.join(modDir, 'traybin', binName);
    if (!fs.existsSync(binPath)) return 'binary tray tidak ditemukan: ' + binPath;
    const st = fs.statSync(binPath);
    if ((st.mode & 0o111) === 0) fs.chmodSync(binPath, 0o755);
    return '';
  } catch (e) {
    return 'gagal menyiapkan binary tray: ' + String(e && e.message || e);
  }
}

// createTray(opts):
//   onOpen, onRestart, onToggleAutostart, onQuit — callback menu
//   autostartEnabled — label awal item autostart
//   iconPath — override icon (default public/kykloo-tray.{png,ico})
//   systray — injectable class SysTray (testing); default require('systray2')
//   platform — override platform (testing)
// Return: { ok:true, tray, ready, updateAutostartLabel, close } | { ok:false, reason }
function createTray(opts = {}) {
  const platform = opts.platform || os.platform();
  let SysTray;
  try {
    SysTray = opts.systray ? resolveSysTray(opts.systray) : resolveSysTray(require('systray2'));
  } catch (e) {
    return { ok: false, reason: 'modul systray2 tidak tersedia: ' + (e && e.message || e) };
  }
  if (typeof SysTray !== 'function') {
    return { ok: false, reason: 'modul systray2 tidak mengekspor class SysTray' };
  }
  // Tanpa display (Linux headless) tray host tidak ada; hanya dicek untuk modul asli
  // agar unit test dengan kelas injeksi tidak bergantung lingkungan grafis.
  if (!opts.systray) {
    if (opts.checkHeadless !== false) {
      const headless = headlessReason(opts.env || process.env, platform);
      if (headless) return { ok: false, reason: headless };
    }
    const binErr = ensureTrayBinaryExecutable(platform);
    if (binErr) return { ok: false, reason: binErr };
  }

  const iconPath = opts.iconPath || defaultIconPath(platform);
  try {
    if (!fs.existsSync(iconPath)) throw new Error('icon tray tidak ditemukan: ' + iconPath);
  } catch (e) {
    return { ok: false, reason: String(e && e.message || e) };
  }

  const sep = (SysTray && SysTray.separator) || { title: '<SEPARATOR>', tooltip: '' };
  let autostartOn = !!opts.autostartEnabled;
  const autostartItem = {
    title: 'Autostart: ' + (autostartOn ? 'ON' : 'OFF'),
    tooltip: 'Jalankan Kyklóo saat device start',
    click: typeof opts.onToggleAutostart === 'function' ? opts.onToggleAutostart : function () {}
  };

  let tray;
  try {
    tray = new SysTray({
      menu: {
        icon: iconPath,
        isTemplateIcon: platform === 'darwin',
        title: 'Kyklóo Proxy',
        tooltip: opts.tooltip || 'Kyklóo Proxy — dashboard lokal',
        items: [
          { title: 'Buka Dashboard', tooltip: 'Buka dashboard di browser', click: opts.onOpen || function () {} },
          sep,
          { title: 'Restart Server', tooltip: 'Restart server Kyklóo', click: opts.onRestart || function () {} },
          autostartItem,
          sep,
          { title: 'Keluar', tooltip: 'Hentikan Kyklóo', click: opts.onQuit || function () {} }
        ]
      },
      debug: false,
      copyDir: false
    });
  } catch (e) {
    return { ok: false, reason: 'tray gagal start: ' + (e && e.message || e) };
  }

  let closed = false;
  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    try {
      if (tray && typeof tray.kill === 'function') {
        // false = jangan paksa process.exit; pemanggil yang menutup proses dengan rapi.
        return Promise.resolve(tray.kill(false)).catch(() => {});
      }
    } catch (e) { /* abaikan */ }
    return Promise.resolve();
  }

  // ready() bisa reject bila binary tray gagal jalan (mis. tray host tidak ada).
  let ready = Promise.resolve(true);
  try {
    if (tray && typeof tray.ready === 'function') {
      ready = Promise.resolve(tray.ready()).then(() => true).catch(() => {
        try { if (tray && typeof tray.kill === 'function') Promise.resolve(tray.kill(false)).catch(() => {}); } catch (e) { /* abaikan */ }
        return false;
      });
    }
  } catch (e) { ready = Promise.resolve(false); }

  try {
    if (typeof tray.onClick === 'function') {
      Promise.resolve(tray.onClick((action) => {
        if (action && action.item && typeof action.item.click === 'function') action.item.click();
      })).catch(() => {});
    }
  } catch (e) { /* onClick gagal — tray tetap tampil tanpa klik */ }

  function updateAutostartLabel(enabled) {
    autostartOn = !!enabled;
    autostartItem.title = 'Autostart: ' + (autostartOn ? 'ON' : 'OFF');
    try {
      if (tray && typeof tray.sendAction === 'function') {
        Promise.resolve(tray.sendAction({ type: 'update-item', item: autostartItem })).catch(() => {});
      }
    } catch (e) { /* label gagal diperbarui — tidak fatal */ }
  }

  return { ok: true, tray, ready, updateAutostartLabel, close };
}

module.exports = { createTray, defaultIconPath, resolveSysTray, headlessReason, ensureTrayBinaryExecutable };
