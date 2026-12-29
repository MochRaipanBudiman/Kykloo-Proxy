// lib/backup.js — rotasi backup file JSON bersama (store & settings).
// Mengikuti pola server.js backupJsonFile: salin ke .bak terbaru + arsip
// bertimestamp, rotasi menyimpan MAX arsip terbaru saja.
const fs = require('fs');
const path = require('path');

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\..+$/, '');
}

// Buat backup dari filePath sebelum ditimpa. Gagal backup TIDAK boleh
// membatalkan penulisan — karena itu semua dibungkus try/catch.
function backupFile(filePath, maxBackups = 5) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const latest = filePath + '.bak';
    try { fs.copyFileSync(filePath, latest); } catch (e) { /* lanjut ke arsip ts */ }
    try {
      let dest = filePath + '.bak-' + stamp();
      if (fs.existsSync(dest)) dest = filePath + '.bak-' + stamp() + '-' + Date.now();
      fs.copyFileSync(filePath, dest);
      // Rotasi: simpan hanya maxBackups arsip bertimestamp terbaru.
      const dir = path.dirname(filePath);
      const prefix = path.basename(filePath) + '.bak-';
      const olds = fs.readdirSync(dir).filter(n => n.startsWith(prefix)).sort();
      while (olds.length > maxBackups) {
        const name = olds.shift();
        try { fs.unlinkSync(path.join(dir, name)); } catch (e) { /* abaikan */ }
      }
    } catch (e) { /* backup ts gagal tidak membatalkan penulisan */ }
    return latest;
  } catch (e) {
    return null;
  }
}

module.exports = { backupFile };