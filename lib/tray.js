// lib/tray.js — system tray desktop (systray2) dengan degradasi anggun.
// Headless / tanpa tray host (Docker, SSH) → createTray mengembalikan { ok:false, reason }
// dan pemanggil lanjut tanpa tray (server/Docker mode tidak bergantung tray).
const fs = require('fs');
const os = require('os');
const path = require('path');

function defaultIconPath() {
  const name = os.platform() === 'win32' ? 'kykloo-tray.ico' : 'kykloo-tray.png';
  return path.join(__dirname, '..', 'public', name);
}

// createTray(opts):
//   onOpen, onRestart, onToggleAutostart, onQuit — callback menu
//   autostartEnabled — label awal item autostart
//   iconPath — override icon (default public/kykloo-tray.{png,ico})
//   systray — injectable class SysTray (testing); default require('systray2')
// Return: { ok:true, tray, updateAutostartLabel } | { ok:false, reason }
function createTray(opts = {}) {
  let SysTray;
  try {
    SysTray = opts.systray || require('systray2');
  } catch (e) {
    return { ok: false, reason: 'modul systray2 tidak tersedia: ' + (e && e.message || e) };
  }
  const iconPath = opts.iconPath || defaultIconPath();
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
        isTemplateIcon: os.platform() === 'darwin',
        title: 'Kyklóo Proxy',
        tooltip: 'Kyklóo Proxy — dashboard lokal',
        items: [
          { title: 'Buka Dashboard', tooltip: 'Buka dashboard di browser', click: opts.onOpen || function () {} },
          sep,
          { title: 'Restart Server', tooltip: 'Restart server Kyklóo', click: opts.onRestart || function () {} },
          autostartItem,
          sep,
          { title: 'Keluar', tooltip: 'Tutup tray (server tetap jalan)', click: opts.onQuit || function () {} }
        ]
      },
      debug: false,
      copyDir: false
    });
  } catch (e) {
    return { ok: false, reason: 'tray gagal start: ' + (e && e.message || e) };
  }

  try {
    if (typeof tray.onClick === 'function') {
      tray.onClick((action) => {
        if (action && action.item && typeof action.item.click === 'function') action.item.click();
      });
    }
  } catch (e) { /* onClick gagal — tray tetap tampil tanpa klik */ }

  function updateAutostartLabel(enabled) {
    autostartOn = !!enabled;
    autostartItem.title = 'Autostart: ' + (autostartOn ? 'ON' : 'OFF');
    try {
      if (tray && typeof tray.sendAction === 'function') {
        tray.sendAction({ type: 'update-item', item: autostartItem });
      }
    } catch (e) { /* label gagal diperbarui — tidak fatal */ }
  }

  return { ok: true, tray, updateAutostartLabel };
}

module.exports = { createTray, defaultIconPath };
