// lib/autostart.js — jalankan Kyklóo otomatis saat device start (zero-dep).
// Linux: ~/.config/autostart/kykloo.desktop (XDG autostart)
// Windows: folder Startup (%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup) via .vbs (tanpa jendela)
// macOS: ~/Library/LaunchAgents/ai.kykloo.proxy.plist (RunAtLoad)
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_NAME = 'Kykloo Proxy';
const LINUX_FILE = 'kykloo.desktop';
const WINDOWS_FILE = 'kykloo.vbs';
const MACOS_FILE = 'ai.kykloo.proxy.plist';

function platformId(platform) {
  const p = String(platform || process.platform);
  if (p === 'win32') return 'windows';
  if (p === 'darwin') return 'macos';
  return 'linux';
}

function linuxTarget(home) {
  const dir = path.join(home, '.config', 'autostart');
  return { dir, file: path.join(dir, LINUX_FILE) };
}

function windowsTarget() {
  const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const dir = path.join(base, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  return { dir, file: path.join(dir, WINDOWS_FILE) };
}

function macosTarget(home) {
  const dir = path.join(home, 'Library', 'LaunchAgents');
  return { dir, file: path.join(dir, MACOS_FILE) };
}

// Isi file autostart per platform. nodePath/scriptPath absolut agar exec tidak bergantung PATH.
function desktopEntry(nodePath, scriptPath) {
  const exec = '"' + nodePath + '" "' + scriptPath + '" --dashboard';
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=' + APP_NAME,
    'Comment=Dashboard + gateway key-pool Kykloo',
    'Exec=' + exec,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    ''
  ].join('\n');
}

function vbsScript(nodePath, scriptPath) {
  // Run(command, windowStyle, wait): 0 = tanpa jendela, False = tidak menunggu.
  const cmd = '"' + nodePath + '" "' + scriptPath + '" --dashboard';
  return 'CreateObject("Wscript.Shell").Run "' + cmd.replace(/"/g, '""') + '", 0, False\r\n';
}

function plist(nodePath, scriptPath) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n<dict>\n' +
    '  <key>Label</key>\n  <string>ai.kykloo.proxy</string>\n' +
    '  <key>ProgramArguments</key>\n  <array>\n' +
    '    <string>' + nodePath + '</string>\n' +
    '    <string>' + scriptPath + '</string>\n' +
    '    <string>--dashboard</string>\n' +
    '  </array>\n' +
    '  <key>RunAtLoad</key>\n  <true/>\n' +
    '</dict>\n</plist>\n';
}

// createAutostart(opts): { platform, home, nodePath, scriptPath } — semua opsional (mudah diuji).
function createAutostart(opts = {}) {
  const platform = platformId(opts.platform);
  const home = opts.home || os.homedir();
  const nodePath = opts.nodePath || process.execPath;
  const scriptPath = opts.scriptPath || path.join(__dirname, '..', 'bin', 'kykloo.js');

  function target() {
    if (platform === 'windows') return Object.assign({ platform }, windowsTarget());
    if (platform === 'macos') return Object.assign({ platform }, macosTarget(home));
    return Object.assign({ platform }, linuxTarget(home));
  }

  function enable() {
    const t = target();
    fs.mkdirSync(t.dir, { recursive: true });
    let content;
    if (t.platform === 'windows') content = vbsScript(nodePath, scriptPath);
    else if (t.platform === 'macos') content = plist(nodePath, scriptPath);
    else content = desktopEntry(nodePath, scriptPath);
    fs.writeFileSync(t.file, content);
    return { enabled: true, platform: t.platform, file: t.file };
  }

  function disable() {
    const t = target();
    try {
      fs.unlinkSync(t.file);
      return { enabled: false, platform: t.platform, file: t.file, removed: true };
    } catch (e) {
      return { enabled: false, platform: t.platform, file: t.file, removed: false };
    }
  }

  function status() {
    const t = target();
    let enabled = false;
    try { enabled = fs.existsSync(t.file); } catch (e) { /* anggap off */ }
    return { enabled, platform: t.platform, file: t.file };
  }

  function toggle() {
    return status().enabled ? disable() : enable();
  }

  return { enable, disable, status, toggle, platform };
}

module.exports = { createAutostart, platformId, desktopEntry, vbsScript, plist };
