// test/test-update.mjs — fitur update aplikasi (lib/update.js + launcher + endpoint server).
// Semua sandbox di /tmp/opencode/kykloo-update-test; data user (pools/settings/usage/.env)
// diuji tetap byte-identical setelah update. Tidak menyentuh file proyek asli.
import { spawn, spawnSync } from 'child_process';
import { rmSync, mkdirSync, readFileSync, writeFileSync, existsSync, cpSync, symlinkSync, chmodSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';
import http from 'http';
import zlib from 'zlib';

const require = createRequire(import.meta.url);
const upd = require('../lib/update.js');
const launcher = require('../bin/kykloo.js');

const SB = '/tmp/opencode/kykloo-update-test';
const PROJ = process.cwd();
const APP_PORT = 3994;
// Versi terpasang dibaca dari package.json proyek (test menyalin proyek ke sandbox).
const EXPECTED_VERSION = JSON.parse(readFileSync(join(PROJ, 'package.json'), 'utf8')).version;

let passed = 0;
let failed = 0;
const log = (m) => console.log(m);
const assert = (cond, m) => { if (cond) { passed++; log(`PASS  ${m}`); } else { failed++; log(`FAIL  ${m}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ============ helper: buat tar.gz dalam test ============ */

function tarEntry(name, content, type = '0', mode = 0o644) {
  const h = Buffer.alloc(512);
  h.write(String(name).slice(0, 100), 0, 100, 'utf8');
  h.write(((mode & 0o7777).toString(8)).padStart(6, '0') + '\0', 100, 8, 'ascii');
  h.write('0000000\0', 108, 8, 'ascii');
  h.write('0000000\0', 116, 8, 'ascii');
  const size = type === '0' ? Buffer.byteLength(content) : 0;
  h.write((size.toString(8)).padStart(7, '0') + '\0', 124, 12, 'ascii');
  h.write((Math.floor(Date.now() / 1000).toString(8)).padStart(7, '0') + '\0', 136, 12, 'ascii');
  h.write('        ', 148, 8, 'ascii'); // checksum — parser test tidak memverifikasi
  h.write(type, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  if (type !== '0') return h;
  const data = Buffer.from(content, 'utf8');
  const pad = Buffer.alloc(((Math.ceil(data.length / 512) * 512) - data.length) || 0);
  return Buffer.concat([h, data, pad]);
}

function buildTarGz(entries) {
  const blocks = [];
  for (const e of entries) {
    if (e.type === '5') blocks.push(tarEntry(e.name.endsWith('/') ? e.name : e.name + '/', '', '5'));
    else blocks.push(tarEntry(e.name, e.content, '0'));
  }
  blocks.push(Buffer.alloc(1024)); // akhir arsip: blok nol
  return zlib.gzipSync(Buffer.concat(blocks));
}

// mockFetch(routes) → fetchImpl tiruan; routes: { match(url), json?, bytes?, text?, status?, headers? }
function mockFetch(routes) {
  return async (url) => {
    for (const r of routes) {
      if (!r.match(String(url))) continue;
      const status = r.status || 200;
      const headers = {
        get: (k) => {
          const key = String(k).toLowerCase();
          if (r.headers && r.headers[key]) return r.headers[key];
          if (key === 'content-length' && r.bytes) return String(r.bytes.length);
          return null;
        }
      };
      return {
        ok: status >= 200 && status < 300,
        status,
        headers,
        json: async () => { if (!r.json) throw new Error('mock: tanpa json'); return r.json; },
        text: async () => r.text != null ? r.text : JSON.stringify(r.json || ''),
        arrayBuffer: async () => {
          if (r.bytes) return r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength);
          return Buffer.from(r.text || JSON.stringify(r.json || ''), 'utf8').buffer;
        }
      };
    }
    return { ok: false, status: 404, headers: { get: () => null }, json: async () => { throw new Error('mock 404'); }, text: async () => 'not found', arrayBuffer: async () => Buffer.from('').buffer };
  };
}

/* ============ sandbox awal ============ */
rmSync(SB, { recursive: true, force: true });
mkdirSync(join(SB, 'tmp'), { recursive: true });

/* ============ Bag U1: semver ============ */
log('\n--- U1: semver ---');
{
  const p = upd.parseVersion('v1.2.3-beta.1');
  assert(p && p.major === 1 && p.minor === 2 && p.patch === 3 && p.prerelease.join('.') === 'beta.1', 'U1a parseVersion v1.2.3-beta.1');
  assert(upd.parseVersion('bukan-versi') === null, 'U1b parseVersion tag tak valid → null');
  assert(upd.normalizeVersion('V0.5.3') === '0.5.3', 'U1c normalizeVersion huruf besar');
  assert(upd.compareVersions('0.5.3', '0.5.4') === -1, 'U1d compare 0.5.3 < 0.5.4');
  assert(upd.compareVersions('2.0.0', '10.0.0') === -1, 'U1e compare numerik 2 < 10');
  assert(upd.compareVersions('1.0.0', '1.0.0-rc1') === 1, 'U1f release > prerelease');
  assert(upd.compareVersions('1.0.0-rc1', '1.0.0-rc2') === -1, 'U1g prerelease urut');
  assert(upd.compareVersions('abc', '1.0.0') === null, 'U1h compare versi tak valid → null');
  assert(upd.isNewerVersion('0.5.4', '0.5.3') === true, 'U1i isNewer 0.5.4 > 0.5.3');
  assert(upd.isNewerVersion('0.5.3', '0.5.3') === false, 'U1j isNewer versi sama → false');
}

/* ============ Bag U2: fetchLatestRelease (mock) ============ */
log('\n--- U2: fetchLatestRelease ---');
{
  let seenUrl = '';
  let seenAgent = '';
  const fetchImpl = async (url, opts = {}) => {
    seenUrl = String(url);
    seenAgent = String((opts.headers || {})['User-Agent'] || '');
    return {
      ok: true, status: 200,
      json: async () => ({
        tag_name: 'v1.2.3', name: 'Rilis 1.2.3', html_url: 'https://github.com/x/y/releases/tag/v1.2.3',
        published_at: '2027-01-01T00:00:00Z', tarball_url: 'https://api.github.com/x/y/tarball/v1.2.3', body: 'catatan'
      })
    };
  };
  const rel = await upd.fetchLatestRelease({ apiUrl: 'https://api.github.com/', repo: 'x/y', appVersion: '1.0.0', fetchImpl });
  assert(seenUrl === 'https://api.github.com/repos/x/y/releases/latest', 'U2a URL GitHub benar (slash akhir dibuang)');
  assert(seenAgent.startsWith('kykloo/'), 'U2b User-Agent kykloo/<versi>');
  assert(rel.version === '1.2.3' && rel.tag === 'v1.2.3' && rel.name === 'Rilis 1.2.3' && rel.body === 'catatan', 'U2c objek rilis ternormalisasi');

  const fetch404 = async () => ({ ok: false, status: 404, text: async () => 'Not Found' });
  let err = null;
  try { await upd.fetchLatestRelease({ repo: 'x/y', fetchImpl: fetch404 }); } catch (e) { err = e; }
  assert(err && /GitHub API HTTP 404/.test(err.message) && err.status === 404, 'U2d HTTP 404 → error berstatus');

  const fetchBadTag = async () => ({ ok: true, json: async () => ({ tag_name: 'bukan-versi' }) });
  err = null;
  try { await upd.fetchLatestRelease({ repo: 'x/y', fetchImpl: fetchBadTag }); } catch (e) { err = e; }
  assert(err && /tag rilis tidak valid/.test(err.message), 'U2e tag tak valid → error');
}

/* ============ Bag U3: extractTarGz ============ */
log('\n--- U3: ekstrak tar.gz ---');
{
  const out = join(SB, 'tar-out');
  const buf = buildTarGz([
    { name: 'kykloo-test-abc123', type: '5' },
    { name: 'kykloo-test-abc123/package.json', content: '{"name":"kykloo","version":"9.9.9"}' },
    { name: 'kykloo-test-abc123/server.js', content: '// server v9' },
    { name: 'kykloo-test-abc123/lib', type: '5' },
    { name: 'kykloo-test-abc123/lib/update.js', content: '// lib update' }
  ]);
  const files = upd.extractTarGz(buf, out);
  const rels = files.map(f => f.rel).sort();
  assert(rels.includes('package.json') && rels.includes('server.js') && rels.includes('lib/update.js'), 'U3a folder akar repo dibuang, rel tanpa prefiks');
  assert(readFileSync(join(out, 'server.js'), 'utf8') === '// server v9', 'U3b isi file benar');
  assert(readFileSync(join(out, 'lib', 'update.js'), 'utf8') === '// lib update', 'U3c file bersarang benar');

  const bad = buildTarGz([{ name: 'kykloo-x/../../escape.txt', content: 'evil' }]);
  let err = null;
  try { upd.extractTarGz(bad, join(SB, 'tar-out-bad')); } catch (e) { err = e; }
  assert(err && /path tar tidak aman|keluar folder/.test(err.message), 'U3d path traversal ../ ditolak');

  let err2 = null;
  try { upd.extractTarGz(Buffer.from('bukan-gzip'), join(SB, 'tar-out-bukan')); } catch (e) { err2 = e; }
  assert(err2 && /gagal mengekstrak arsip rilis/.test(err2.message), 'U3e bukan gzip → error jelas');
}

/* ============ Bag U4: proteksi data user ============ */
log('\n--- U4: isProtectedRel + collectProtectedFiles ---');
{
  assert(upd.isProtectedRel('pools.json') && upd.isProtectedRel('settings.json') && upd.isProtectedRel('usage.jsonl'), 'U4a file data utama dilindungi');
  assert(upd.isProtectedRel('.env') && upd.isProtectedRel('.env.production') && !upd.isProtectedRel('.env.example'), 'U4b .env dilindungi, .env.example tidak');
  assert(upd.isProtectedRel('backups/pools.json.bak-20270101') && upd.isProtectedRel('kykloo.log') && upd.isProtectedRel('kykloo.pid'), 'U4c backup/log/pid dilindungi');
  assert(upd.isProtectedRel('node_modules/express/index.js') && !upd.isProtectedRel('server.js') && !upd.isProtectedRel('lib/update.js'), 'U4d node_modules dilindungi, kode bebas');
  assert(upd.isProtectedRel('data-custom.json', ['data-custom.json']), 'U4e path proteksi tambahan dihormati');

  const proot = join(SB, 'protect');
  mkdirSync(join(proot, 'lib'), { recursive: true });
  mkdirSync(join(proot, 'backups'), { recursive: true });
  mkdirSync(join(proot, 'node_modules', 'express'), { recursive: true });
  writeFileSync(join(proot, 'pools.json'), '{"pools":{}}');
  writeFileSync(join(proot, 'settings.json'), '{}');
  writeFileSync(join(proot, 'usage.jsonl'), 'x\n');
  writeFileSync(join(proot, '.env'), 'A=1\n');
  writeFileSync(join(proot, '.env.example'), '# contoh\n');
  writeFileSync(join(proot, 'server.js'), '// server');
  writeFileSync(join(proot, 'lib', 'app.js'), '// app');
  writeFileSync(join(proot, 'backups', 'pools.json.bak-20270101'), '{}');
  writeFileSync(join(proot, 'kykloo.log'), 'log\n');
  writeFileSync(join(proot, 'node_modules', 'express', 'index.js'), '// ex');
  writeFileSync(join(proot, 'data-custom.json'), '{"custom":true}');
  const found = upd.collectProtectedFiles(proot, [join(proot, 'data-custom.json')]).sort();
  // node_modules sengaja tidak discan (dikelola npm install), sisanya harus tepat.
  const want = ['backups/pools.json.bak-20270101', 'data-custom.json', 'kykloo.log', 'pools.json', 'settings.json', 'usage.jsonl', '.env'].sort();
  assert(JSON.stringify(found) === JSON.stringify(want), 'U4f collectProtectedFiles tepat (tanpa server.js/lib/app.js/.env.example): ' + found.join(','));

  // File runtime volatil: tetap dilindungi dari ditimpa rilis, tapi tidak diverifikasi checksum.
  assert(upd.isVolatileRel('kykloo.log') && upd.isVolatileRel('logs/app.log') && upd.isVolatileRel('kykloo.pid'), 'U4g log/pid volatil');
  assert(upd.isVolatileRel(upd.UPDATE_RESULT_FILE) && upd.isVolatileRel(upd.UPDATE_LOCK_FILE) && upd.isVolatileRel('.kykloo-update-tmp'), 'U4h lock/hasil update volatil');
  assert(!upd.isVolatileRel('pools.json') && !upd.isVolatileRel('settings.json') && !upd.isVolatileRel('usage.jsonl') && !upd.isVolatileRel('.env') && !upd.isVolatileRel('package.json'), 'U4i data user & kode tidak volatil');
}

/* ============ Bag U5: applyStagedUpdate + rollback ============ */
log('\n--- U5: applyStagedUpdate ---');
{
  const root = join(SB, 'staged-app');
  mkdirSync(join(root, 'lib'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'kykloo', version: '0.1.0', dependencies: { express: '^4.19.2' } }, null, 2));
  writeFileSync(join(root, 'server.js'), '// server lama');
  writeFileSync(join(root, 'lib', 'old.js'), '// lama');
  writeFileSync(join(root, 'pools.json'), '{"pools":{"a":1}}');
  writeFileSync(join(root, 'settings.json'), '{"tokens":{}}');
  writeFileSync(join(root, 'usage.jsonl'), '{"t":1}\n');
  writeFileSync(join(root, '.env'), 'PORT=1234\n');
  const before = {
    pools: readFileSync(join(root, 'pools.json')),
    settings: readFileSync(join(root, 'settings.json')),
    usage: readFileSync(join(root, 'usage.jsonl')),
    env: readFileSync(join(root, '.env'))
  };

  const stage = join(SB, 'staged-new');
  mkdirSync(join(stage, 'lib'), { recursive: true });
  writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'kykloo', version: '0.2.0', dependencies: { express: '^4.19.2' } }, null, 2));
  writeFileSync(join(stage, 'server.js'), '// server baru v0.2.0');
  writeFileSync(join(stage, 'lib', 'new.js'), '// baru');

  const res = await upd.applyStagedUpdate({ root, stageDir: stage, targetVersion: '0.2.0', currentVersion: '0.1.0', runInstall: false });
  assert(res.ok === true && res.toVersion === '0.2.0' && res.depsChanged === false, 'U5a apply sukses, deps sama → tanpa npm install');
  assert(readFileSync(join(root, 'server.js'), 'utf8') === '// server baru v0.2.0', 'U5b file kode baru terpasang');
  assert(readFileSync(join(root, 'lib', 'new.js'), 'utf8') === '// baru', 'U5c file baru dibuat');
  assert(readFileSync(join(root, 'lib', 'old.js'), 'utf8') === '// lama', 'U5d file tak bernama di rilis tetap ada');
  assert(readFileSync(join(root, 'pools.json')).equals(before.pools), 'U5e pools.json byte-identical');
  assert(readFileSync(join(root, 'settings.json')).equals(before.settings), 'U5f settings.json byte-identical');
  assert(readFileSync(join(root, 'usage.jsonl')).equals(before.usage), 'U5g usage.jsonl byte-identical');
  assert(readFileSync(join(root, '.env')).equals(before.env), 'U5h .env byte-identical');
  assert(res.protectedFiles >= 4, 'U5i jumlah file terlindungi ≥ 4');

  // Rollback: file rilis 'lib' bertabrakan dengan folder 'lib' di root → gagal → restore.
  const rroot = join(SB, 'rollback-app');
  mkdirSync(join(rroot, 'lib'), { recursive: true });
  writeFileSync(join(rroot, 'package.json'), JSON.stringify({ name: 'kykloo', version: '0.3.0', dependencies: { express: '^4.19.2' } }));
  writeFileSync(join(rroot, 'server.js'), '// server lama');
  writeFileSync(join(rroot, 'lib', 'keep.js'), '// jangan hilang');
  writeFileSync(join(rroot, 'pools.json'), '{"pools":{"b":2}}');
  const rstage = join(SB, 'rollback-stage');
  mkdirSync(rstage, { recursive: true });
  writeFileSync(join(rstage, 'package.json'), JSON.stringify({ name: 'kykloo', version: '0.4.0', dependencies: { express: '^4.19.2' } }));
  writeFileSync(join(rstage, 'server.js'), '// server baru');
  writeFileSync(join(rstage, 'lib'), 'tabrakan-dengan-folder'); // file, bukan folder

  let threw = null;
  try { await upd.applyStagedUpdate({ root: rroot, stageDir: rstage, targetVersion: '0.4.0', currentVersion: '0.3.0', runInstall: false }); }
  catch (e) { threw = e; }
  assert(threw !== null, 'U5j apply gagal saat file bentrok → error dilempar');
  assert(readFileSync(join(rroot, 'server.js'), 'utf8') === '// server lama', 'U5k rollback: server.js kembali ke versi lama');
  assert(JSON.parse(readFileSync(join(rroot, 'package.json'), 'utf8')).version === '0.3.0', 'U5l rollback: package.json lama pulih');
  assert(readFileSync(join(rroot, 'lib', 'keep.js'), 'utf8') === '// jangan hilang', 'U5m rollback: file lama di folder tetap utuh');
  assert(readFileSync(join(rroot, 'pools.json'), 'utf8') === '{"pools":{"b":2}}', 'U5n rollback: data user utuh');
}

/* ============ Bag U6: applyRelease end-to-end (mock unduhan) ============ */
log('\n--- U6: applyRelease ---');
{
  const root = join(SB, 'release-app');
  mkdirSync(join(root, 'lib'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'kykloo', version: '0.4.0', dependencies: { express: '^4.19.2', systray2: '^2.1.4' } }, null, 2));
  writeFileSync(join(root, 'server.js'), '// v0.4.0');
  writeFileSync(join(root, 'pools.json'), '{"pools":{"c":3}}');
  writeFileSync(join(root, 'settings.json'), '{"apiToken":"x"}');
  writeFileSync(join(root, 'usage.jsonl'), '{"t":3}\n');
  writeFileSync(join(root, '.env'), 'K=V\n');
  const before = {
    pools: readFileSync(join(root, 'pools.json')),
    settings: readFileSync(join(root, 'settings.json')),
    usage: readFileSync(join(root, 'usage.jsonl')),
    env: readFileSync(join(root, '.env'))
  };

  const tarball = buildTarGz([
    { name: 'kykloo-rel-050', type: '5' },
    { name: 'kykloo-rel-050/package.json', content: JSON.stringify({ name: 'kykloo', version: '0.5.0', dependencies: { express: '^4.19.2', systray2: '^2.1.4' } }, null, 2) },
    { name: 'kykloo-rel-050/server.js', content: '// v0.5.0' },
    { name: 'kykloo-rel-050/lib', type: '5' },
    { name: 'kykloo-rel-050/lib/feature.js', content: '// fitur baru' }
  ]);
  const release = { tag: 'v0.5.0', version: '0.5.0', name: 'v0.5.0', url: 'https://example.test/r', publishedAt: null, tarballUrl: 'https://mock.test/dl/test.tar.gz', body: '' };
  const fetchImpl = mockFetch([
    { match: (u) => u === release.tarballUrl, bytes: tarball }
  ]);

  const res = await upd.applyRelease({
    root, release, currentVersion: '0.4.0', fetchImpl, runInstall: false,
    protectedPaths: [join(root, 'pools.json'), join(root, 'settings.json'), join(root, 'usage.jsonl'), join(root, '.env')],
    tmpRoot: join(SB, 'tmp')
  });
  assert(res.ok === true && res.toVersion === '0.5.0' && res.updatedFiles >= 3, 'U6a applyRelease sukses v0.4.0 → v0.5.0');
  assert(res.protectedFiles >= 4, 'U6b file terlindungi ≥ 4');
  assert(readFileSync(join(root, 'server.js'), 'utf8') === '// v0.5.0', 'U6c server.js versi baru');
  assert(readFileSync(join(root, 'lib', 'feature.js'), 'utf8') === '// fitur baru', 'U6d file rilis baru terpasang');
  assert(readFileSync(join(root, 'pools.json')).equals(before.pools), 'U6e pools.json tidak berubah');
  assert(readFileSync(join(root, 'settings.json')).equals(before.settings), 'U6f settings.json tidak berubah');
  assert(readFileSync(join(root, 'usage.jsonl')).equals(before.usage), 'U6g usage.jsonl tidak berubah');
  assert(readFileSync(join(root, '.env')).equals(before.env), 'U6h .env tidak berubah');
  const resultFile = upd.readUpdateResult(root);
  assert(resultFile && resultFile.ok === true && resultFile.toVersion === '0.5.0', 'U6i kykloo-update-result.json tertulis');
  assert(!existsSync(join(root, upd.UPDATE_LOCK_FILE)), 'U6j lock dilepas setelah selesai');

  // Sudah versi terbaru → ALREADY_LATEST.
  let err = null;
  try { await upd.applyRelease({ root, release, currentVersion: '0.5.0', fetchImpl, runInstall: false, tmpRoot: join(SB, 'tmp') }); }
  catch (e) { err = e; }
  assert(err && err.code === 'ALREADY_LATEST', 'U6k apply saat sudah terbaru → ALREADY_LATEST');

  // Versi rilis vs package.json rilis tidak cocok → error.
  err = null;
  try { await upd.applyRelease({ root, release: Object.assign({}, release, { version: '0.6.0', tag: 'v0.6.0' }), currentVersion: '0.4.0', fetchImpl, runInstall: false, tmpRoot: join(SB, 'tmp') }); }
  catch (e) { err = e; }
  assert(err && /versi rilis tidak cocok/.test(err.message), 'U6l package.json rilis ≠ versi target → error');
  assert(readFileSync(join(root, 'server.js'), 'utf8') === '// v0.5.0', 'U6m kegagalan tidak merusak file yang sudah terpasang');
}

/* ============ Bag U6b: log/pid berubah saat update tidak menggagalkan ============ */
log('\n--- U6b: file runtime volatil tidak memicu PROTECTED_CHANGED ---');
{
  const root = join(SB, 'volatile-app');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'kykloo', version: '0.4.0', dependencies: { express: '^4.19.2' } }, null, 2));
  writeFileSync(join(root, 'server.js'), '// v0.4.0');
  writeFileSync(join(root, 'pools.json'), '{"pools":{"keep":true}}');
  writeFileSync(join(root, 'settings.json'), '{"tokens":{"default":"t"}}');
  writeFileSync(join(root, 'usage.jsonl'), '{"t":1}\n');
  writeFileSync(join(root, '.env'), 'PORT=27110\n');
  writeFileSync(join(root, 'kykloo.log'), 'log awal\n');
  const before = {
    pools: readFileSync(join(root, 'pools.json')),
    settings: readFileSync(join(root, 'settings.json')),
    usage: readFileSync(join(root, 'usage.jsonl')),
    env: readFileSync(join(root, '.env'))
  };

  const stage = join(SB, 'volatile-new');
  mkdirSync(join(stage, 'lib'), { recursive: true });
  // dependencies berubah → npm install dijalankan (titik saat server terus menulis log).
  writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'kykloo', version: '0.5.0', dependencies: { express: '^4.19.2', systray2: '^2.1.4' } }, null, 2));
  writeFileSync(join(stage, 'server.js'), '// v0.5.0');
  writeFileSync(join(stage, 'lib', 'baru.js'), '// baru');

  // Fake npm: menulis ke kykloo.log seolah server mencatat progres update.
  const fakeNpm = join(SB, 'fake-npm-volatile.sh');
  const logPath = join(root, 'kykloo.log');
  writeFileSync(fakeNpm, '#!/bin/sh\nprintf "log saat npm install\\n" >> "' + logPath + '"\nexit 0\n');
  try { chmodSync(fakeNpm, 0o755); } catch (e) { /* abaikan */ }

  let err = null;
  let res = null;
  try {
    res = await upd.applyStagedUpdate({
      root, stageDir: stage, targetVersion: '0.5.0', currentVersion: '0.4.0',
      runInstall: true, npmBin: fakeNpm
    });
  } catch (e) { err = e; }

  assert(!err, 'U6b1 log berubah selama update TIDAK menggagalkan update' + (err ? ': ' + err.message : ''));
  assert(res && res.ok === true && res.depsChanged === true, 'U6b2 apply sukses dengan npm install');
  assert(readFileSync(join(root, 'pools.json')).equals(before.pools), 'U6b3 pools.json tetap utuh');
  assert(readFileSync(join(root, 'settings.json')).equals(before.settings), 'U6b4 settings.json tetap utuh');
  assert(readFileSync(join(root, 'usage.jsonl')).equals(before.usage), 'U6b5 usage.jsonl tetap utuh');
  assert(readFileSync(join(root, '.env')).equals(before.env), 'U6b6 .env tetap utuh');
  assert(readFileSync(join(root, 'kykloo.log'), 'utf8').includes('log saat npm install'), 'U6b7 kykloo.log tidak dipulihkan/ditimpa');
  assert(readFileSync(join(root, 'server.js'), 'utf8') === '// v0.5.0', 'U6b8 kode baru terpasang');
}

/* ============ Bag U7: lock ============ */
log('\n--- U7: lock update ---');
{
  const lroot = join(SB, 'lock-app');
  mkdirSync(lroot, { recursive: true });
  assert(upd.acquireUpdateLock(lroot) === true, 'U7a lock pertama berhasil');
  const lockInfo = JSON.parse(readFileSync(join(lroot, upd.UPDATE_LOCK_FILE), 'utf8'));
  assert(lockInfo.pid === process.pid, 'U7b lock berisi pid proses');

  let err = null;
  try { upd.acquireUpdateLock(lroot); } catch (e) { err = e; }
  assert(err && err.code === 'UPDATE_BUSY', 'U7c lock aktif → UPDATE_BUSY');

  upd.releaseUpdateLock(lroot);
  assert(!existsSync(join(lroot, upd.UPDATE_LOCK_FILE)), 'U7d releaseUpdateLock menghapus lock');

  // Lock basi (pid mati) → dibersihkan dan lock baru berhasil.
  const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  writeFileSync(join(lroot, upd.UPDATE_LOCK_FILE), JSON.stringify({ pid: dead.pid, at: new Date().toISOString() }) + '\n');
  assert(upd.acquireUpdateLock(lroot) === true, 'U7e lock basi (pid mati) → diambil alih');
  upd.releaseUpdateLock(lroot);
}

/* ============ Bag U8: createUpdateService ============ */
log('\n--- U8: createUpdateService ---');
{
  // Nonaktif.
  const droot = join(SB, 'svc-disabled');
  mkdirSync(droot, { recursive: true });
  const svcOff = upd.createUpdateService({ enabled: false, appVersion: '1.0.0', root: droot });
  assert(svcOff.getState().enabled === false, 'U8a service nonaktif → enabled false');
  let threw = null;
  try { await svcOff.applyUpdate({}); } catch (e) { threw = e; }
  assert(threw && threw.code === 'UPDATE_DISABLED', 'U8b applyUpdate saat nonaktif → UPDATE_DISABLED');

  // Aktif dengan mock GitHub.
  const eroot = join(SB, 'svc-enabled');
  mkdirSync(eroot, { recursive: true });
  const releaseJson = { tag_name: 'v2.0.0', name: 'v2.0.0', html_url: 'https://example.test/2', published_at: '2027-01-02T00:00:00Z', tarball_url: 'https://mock.test/svc.tar.gz', body: 'note' };
  const svcTarball = buildTarGz([
    { name: 'svc-rel', type: '5' },
    { name: 'svc-rel/package.json', content: JSON.stringify({ name: 'kykloo', version: '2.0.0', dependencies: { express: '^4.19.2' } }) },
    { name: 'svc-rel/server.js', content: '// svc v2' }
  ]);
  let fetchCalls = 0;
  const fetchOk = mockFetch([
    { match: (u) => u.includes('/releases/latest'), json: releaseJson },
    { match: (u) => u === 'https://mock.test/svc.tar.gz', bytes: svcTarball }
  ]);
  const counted = async (url, opts) => { fetchCalls++; return fetchOk(url, opts); };
  const svc = upd.createUpdateService({ appVersion: '1.0.0', root: eroot, intervalMs: 60000, startupDelayMs: 0, minManualCheckMs: 30000, fetchImpl: counted, protectedPaths: [join(eroot, 'pools.json')] });

  const events = [];
  const unsub = svc.subscribe((st) => events.push(st));
  const st1 = await svc.checkManual();
  assert(st1.updateAvailable === true && st1.latestVersion === '2.0.0' && st1.release && st1.release.tag === 'v2.0.0', 'U8c checkManual → update tersedia v2.0.0');
  assert(events.length >= 1 && events[events.length - 1].latestVersion === '2.0.0', 'U8d subscribe menerima event perubahan status');

  threw = null;
  try { await svc.checkManual(); } catch (e) { threw = e; }
  assert(threw && threw.code === 'THROTTLED', 'U8e checkManual beruntun → THROTTLED');

  threw = null;
  try { await svc.applyUpdate({ version: '9.9.9' }); } catch (e) { threw = e; }
  assert(threw && threw.code === 'VERSION_MISMATCH', 'U8f apply versi tak cocok → VERSION_MISMATCH');

  writeFileSync(join(eroot, 'pools.json'), '{"pools":{"svc":1}}');
  const poolsBefore = readFileSync(join(eroot, 'pools.json'));
  const applied = await svc.applyUpdate({ version: '2.0.0', runInstall: false, tmpRoot: join(SB, 'tmp'), onRestart: async () => {} });
  assert(applied.ok === true && applied.toVersion === '2.0.0', 'U8g applyUpdate sukses');
  assert(svc.getState().apply.status === 'done' && svc.getState().apply.version === '2.0.0', 'U8h status apply akhir = done');
  assert(svc.isApplying() === false, 'U8i isApplying false setelah selesai');
  assert(readFileSync(join(eroot, 'server.js'), 'utf8') === '// svc v2', 'U8j file rilis terpasang di root service');
  assert(readFileSync(join(eroot, 'pools.json')).equals(poolsBefore), 'U8k data service tidak berubah');
  unsub();

  // Jalur error: unduhan rilis gagal.
  const froot = join(SB, 'svc-fail');
  mkdirSync(froot, { recursive: true });
  const svcFail = upd.createUpdateService({
    appVersion: '1.0.0', root: froot, intervalMs: 60000, startupDelayMs: 0,
    fetchImpl: mockFetch([
      { match: (u) => u.includes('/releases/latest'), json: releaseJson },
      { match: (u) => u === 'https://mock.test/svc.tar.gz', status: 500, text: 'server error' }
    ])
  });
  await svcFail.checkNow();
  threw = null;
  try { await svcFail.applyUpdate({ runInstall: false }); } catch (e) { threw = e; }
  assert(threw !== null && /HTTP 500/.test(String(threw.message)), 'U8l unduhan gagal → apply melempar error');
  assert(svcFail.getState().apply.status === 'error' && /HTTP 500/.test(svcFail.getState().apply.error || ''), 'U8m status apply = error dengan pesan');

  // start/stop: pengecekan terjadwal berjalan dan berhenti.
  // (interval minimum service 1000ms; startup check + interval tick diuji.)
  const sroot = join(SB, 'svc-timer');
  mkdirSync(sroot, { recursive: true });
  let timerCalls = 0;
  const svcTimer = upd.createUpdateService({
    appVersion: '1.0.0', root: sroot, startupDelayMs: 20, intervalMs: 1000,
    fetchImpl: async (url, opts) => { timerCalls++; return mockFetch([{ match: () => true, json: releaseJson }])(url, opts); }
  });
  svcTimer.start();
  await sleep(260);
  const n1 = timerCalls;
  assert(n1 >= 1, 'U8n start() → pengecekan terjadwal berjalan (' + n1 + 'x)');
  svcTimer.stop();
  await sleep(900); // melewati tick interval 1000ms berikutnya
  assert(timerCalls === n1, 'U8o stop() → tidak ada pengecekan baru');
}

/* ============ Bag U9: launcher CLI ============ */
log('\n--- U9: launcher (bin/kykloo.js) ---');
{
  const a1 = launcher.parseArgs(['update']);
  assert(a1.mode === 'update' && a1.yes === false, 'U9a parseArgs update');
  const a2 = launcher.parseArgs(['--update', '-y']);
  assert(a2.mode === 'update' && a2.yes === true, 'U9b parseArgs --update -y');
  const a3 = launcher.parseArgs(['--server', '--no-browser']);
  assert(a3.mode === 'server' && a3.browser === false, 'U9c parseArgs regresi --server --no-browser');

  // checkForUpdateCli nonaktif via env.
  const savedEnv = { ...process.env };
  process.env.UPDATE_CHECK_ENABLED = 'false';
  let chk = await launcher.checkForUpdateCli({});
  assert(chk.enabled === false && chk.updateAvailable === false, 'U9d UPDATE_CHECK_ENABLED=false → cek nonaktif');
  process.env.UPDATE_CHECK_ENABLED = 'true';
  process.env.UPDATE_API_URL = 'https://mock.launcher.local';
  process.env.UPDATE_REPO = 'test/launcher';
  process.env.KYKLOO_PID_FILE = join(SB, 'launcher-app', 'kykloo.pid');
  mkdirSync(join(SB, 'launcher-app'), { recursive: true });

  // checkForUpdateCli dengan mock.
  const relJson = { tag_name: 'v0.2.0', name: 'v0.2.0', html_url: 'https://example.test/l', published_at: '2027-01-03T00:00:00Z', tarball_url: 'https://mock.launcher.local/t.tar.gz', body: '' };
  const lTarball = buildTarGz([
    { name: 'launcher-rel', type: '5' },
    { name: 'launcher-rel/package.json', content: JSON.stringify({ name: 'kykloo', version: '0.2.0', dependencies: { express: '^4.19.2' } }) },
    { name: 'launcher-rel/server.js', content: '// launcher v0.2.0' }
  ]);
  const lFetch = mockFetch([
    { match: (u) => u.includes('/releases/latest'), json: relJson },
    { match: (u) => u === 'https://mock.launcher.local/t.tar.gz', bytes: lTarball }
  ]);
  chk = await launcher.checkForUpdateCli({ currentVersion: '0.1.0', fetchImpl: lFetch });
  assert(chk.enabled === true && chk.updateAvailable === true && chk.latestVersion === '0.2.0' && chk.currentVersion === '0.1.0', 'U9e checkForUpdateCli → update tersedia');

  const notice = launcher.formatReleaseNotice({ currentVersion: '0.1.0', latestVersion: '0.2.0', release: { name: 'v0.2.0', tag: 'v0.2.0', url: 'https://example.test/l', publishedAt: '2027-01-03T00:00:00Z' } });
  assert(/0\.1\.0/.test(notice) && /0\.2\.0/.test(notice), 'U9f formatReleaseNotice memuat versi lama→baru');

  const paths = launcher.protectedPathsFor('/tmp/xyz-root');
  assert(paths.length === 3 && paths.every(p => /\/tmp\/xyz-root\/(pools\.json|settings\.json|usage\.jsonl)$/.test(p)), 'U9g protectedPathsFor → pools/settings/usage');

  // readPidInfo: file PID valid vs tidak ada.
  writeFileSync(process.env.KYKLOO_PID_FILE, JSON.stringify({ pid: process.pid, port: 4321, host: '127.0.0.1', version: '0.1.0' }) + '\n');
  let pidInfo = launcher.readPidInfo();
  assert(pidInfo && pidInfo.pid === process.pid && pidInfo.port === 4321, 'U9h readPidInfo membaca PID file valid');
  rmSync(process.env.KYKLOO_PID_FILE, { force: true });
  pidInfo = launcher.readPidInfo();
  assert(pidInfo === null, 'U9i readPidInfo tanpa file → null');

  // actionUpdate non-interaktif tanpa --yes → hanya memberi tahu.
  let r = await launcher.actionUpdate({ interactive: false, currentVersion: '0.1.0', fetchImpl: lFetch, root: join(SB, 'launcher-app'), checkTimeoutMs: 1000 });
  assert(r.ok === false && r.nonInteractive === true && r.latestVersion === '0.2.0', 'U9j actionUpdate non-TTY tanpa --yes → saran non-interaktif');

  // actionUpdate --yes → benar-benar memasang di sandbox.
  const lroot = join(SB, 'launcher-app');
  mkdirSync(join(lroot, 'lib'), { recursive: true });
  writeFileSync(join(lroot, 'package.json'), JSON.stringify({ name: 'kykloo', version: '0.1.0', dependencies: { express: '^4.19.2' } }, null, 2));
  writeFileSync(join(lroot, 'server.js'), '// launcher v0.1.0');
  writeFileSync(join(lroot, 'pools.json'), '{"pools":{"l":1}}');
  writeFileSync(join(lroot, 'settings.json'), '{}');
  writeFileSync(join(lroot, 'usage.jsonl'), '{"t":1}\n');
  writeFileSync(join(lroot, '.env'), 'L=1\n');
  const lBefore = {
    pools: readFileSync(join(lroot, 'pools.json')),
    settings: readFileSync(join(lroot, 'settings.json')),
    usage: readFileSync(join(lroot, 'usage.jsonl')),
    env: readFileSync(join(lroot, '.env'))
  };
  r = await launcher.actionUpdate({ yes: true, root: lroot, currentVersion: '0.1.0', fetchImpl: lFetch, runInstall: false, tmpRoot: join(SB, 'tmp'), checkTimeoutMs: 1000 });
  assert(r.ok === true && r.updated === true && r.result.toVersion === '0.2.0', 'U9k actionUpdate --yes → sukses v0.2.0');
  assert(readFileSync(join(lroot, 'server.js'), 'utf8') === '// launcher v0.2.0', 'U9l file launcher terpasang');
  assert(readFileSync(join(lroot, 'pools.json')).equals(lBefore.pools), 'U9m pools.json launcher tidak berubah');
  assert(readFileSync(join(lroot, 'settings.json')).equals(lBefore.settings), 'U9n settings.json launcher tidak berubah');
  assert(readFileSync(join(lroot, 'usage.jsonl')).equals(lBefore.usage), 'U9o usage.jsonl launcher tidak berubah');
  assert(readFileSync(join(lroot, '.env')).equals(lBefore.env), 'U9p .env launcher tidak berubah');

  // Pulihkan env.
  for (const k of ['UPDATE_CHECK_ENABLED', 'UPDATE_API_URL', 'UPDATE_REPO', 'KYKLOO_PID_FILE']) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}

/* ============ Bag I10: endpoint server + SSE + apply/restart nyata ============ */
log('\n--- I10: integrasi server (sandbox copy proyek) ---');

// server.js minimal untuk rilis tiruan v9.9.0 (setelah restart, server ini yang jalan).
const RELEASE_SERVER_JS = `// server.js — rilis sandbox v9.9.0 (dibuat test-update.mjs)
const http = require('http');
const fs = require('fs');
const path = require('path');
const APP_VERSION = '9.9.0';
const PORT = Number(process.env.PORT) || 27110;
const PID_FILE = process.env.KYKLOO_PID_FILE ? path.resolve(process.env.KYKLOO_PID_FILE) : path.join(__dirname, 'kykloo.pid');
try {
  fs.writeFileSync(PID_FILE, JSON.stringify({ pid: process.pid, host: '127.0.0.1', port: PORT, version: APP_VERSION, startedAt: new Date().toISOString() }) + '\\n');
} catch (e) { /* pid opsional */ }
http.createServer((req, res) => {
  const u = String(req.url || '').split('?')[0];
  res.setHeader('content-type', 'application/json');
  if (u === '/health') {
    res.writeHead(200);
    res.end(JSON.stringify({ status: 'ok', app: 'kykloo', version: APP_VERSION, uptime: Math.round(process.uptime()), timestamp: new Date().toISOString(), checks: {} }));
    return;
  }
  if (u === '/api/update' || u === '/api/update/status') {
    res.writeHead(200);
    res.end(JSON.stringify({ enabled: true, currentVersion: APP_VERSION, latestVersion: APP_VERSION, updateAvailable: false, release: null, checkedAt: new Date().toISOString(), checking: false, error: null, apply: { status: 'done', version: APP_VERSION, message: 'Update ke v' + APP_VERSION + ' selesai.', error: null, startedAt: null, updatedAt: new Date().toISOString() }, lastApply: null }));
    return;
  }
  res.writeHead(404);
  res.end(JSON.stringify({ error: { message: 'tidak ditemukan' } }));
}).listen(PORT, '127.0.0.1');
`;

const appDir = join(SB, 'integration', 'app');
mkdirSync(appDir, { recursive: true });
for (const item of ['server.js', 'proxy.js', 'package.json', 'package-lock.json', 'bin', 'lib', 'public']) {
  cpSync(join(PROJ, item), join(appDir, item), { recursive: true });
}
symlinkSync(join(PROJ, 'node_modules'), join(appDir, 'node_modules'), 'dir');
writeFileSync(join(appDir, 'pools.json'), '{"pools":{"i":1}}\n');
writeFileSync(join(appDir, 'usage.jsonl'), '{"t":1,"tok":5}\n');
writeFileSync(join(appDir, '.env'), 'KYKLOO_INTEGRATION=1\n');

// Mock GitHub Releases (HTTP nyata) agar service server benar-benar mengecek.
const mockReleasesJson = (tarballUrl) => JSON.stringify({
  tag_name: 'v9.9.0', name: 'v9.9.0 (tes)', html_url: 'https://github.com/test/repo/releases/tag/v9.9.0',
  published_at: '2027-01-04T00:00:00Z', tarball_url: tarballUrl, body: 'Rilis tes update'
});
const relTarball = buildTarGz([
  { name: 'kykloo-990', type: '5' },
  { name: 'kykloo-990/package.json', content: JSON.stringify({ name: 'kykloo', version: '9.9.0', dependencies: { express: '^4.19.2', systray2: '^2.1.4' } }, null, 2) },
  { name: 'kykloo-990/server.js', content: RELEASE_SERVER_JS },
  { name: 'kykloo-990/lib', type: '5' },
  { name: 'kykloo-990/lib/new-feature.js', content: '// fitur baru v9.9.0\nmodule.exports = { ok: true };\n' }
]);
let mockPort = 0;
const mockGitHub = http.createServer((req, res) => {
  const url = String(req.url || '');
  if (url === '/repos/test/repo/releases/latest') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(mockReleasesJson(`http://127.0.0.1:${mockPort}/tarball/test.tar.gz`));
    return;
  }
  if (url === '/tarball/test.tar.gz') {
    res.writeHead(200, { 'content-type': 'application/x-tar' });
    res.end(relTarball);
    return;
  }
  res.writeHead(404);
  res.end('{}');
});
await new Promise((r) => mockGitHub.listen(0, '127.0.0.1', r));
mockPort = mockGitHub.address().port;

const appLogs = [];
const app = spawn(process.execPath, ['server.js'], {
  cwd: appDir,
  env: {
    ...process.env,
    HOME: join(SB, 'integration', 'home'),
    XDG_CONFIG_HOME: join(SB, 'integration', 'xdg'),
    PATH: join(SB, 'integration', 'bin'),
    PORT: String(APP_PORT),
    POOLS_PATH: join(appDir, 'pools.json'),
    SETTINGS_PATH: join(appDir, 'settings.json'),
    USAGE_PATH: join(appDir, 'usage.jsonl'),
    KYKLOO_NO_TRAY: '1',
    KEY_HEALTH_ENABLED: 'false',
    UPDATE_CHECK_ENABLED: 'true',
    UPDATE_API_URL: `http://127.0.0.1:${mockPort}`,
    UPDATE_REPO: 'test/repo',
    UPDATE_CHECK_TIMEOUT_MS: '3000',
    UPDATE_CHECK_INTERVAL_MS: '60000',
    KYKLOO_PID_FILE: join(SB, 'integration', 'kykloo.pid')
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
app.stdout.on('data', d => appLogs.push(String(d)));
app.stderr.on('data', d => appLogs.push('ERR ' + String(d)));

const BASE = `http://127.0.0.1:${APP_PORT}`;
let cookie = '';
async function api(pathname, opts = {}) {
  const { headers = {}, ...rest } = opts;
  const res = await fetch(BASE + pathname, Object.assign({}, rest, {
    headers: Object.assign({}, cookie ? { cookie } : {}, headers)
  }));
  let data = null;
  try { data = await res.json(); } catch (e) { /* bukan JSON */ }
  return { status: res.status, data, headers: res.headers };
}

try {
  // Tunggu server siap.
  let up = false;
  for (let i = 0; i < 60; i++) {
    try { const res = await fetch(BASE + '/health'); if (res.ok) { up = true; break; } } catch (e) { /* belum siap */ }
    await sleep(150);
  }
  assert(up, 'I10a server sandbox start');

  // Status update awal (first-run, tanpa password).
  let r = await api('/api/update');
  assert(r.status === 200 && r.data.currentVersion === EXPECTED_VERSION && r.data.enabled === true, 'I10b GET /api/update → versi terpasang ' + EXPECTED_VERSION);

  // Setup password → endpoint jadi terlindungi.
  r = await api('/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'RahasiaUpdate1!' }) });
  assert(r.status === 200 && r.data.configured === true, 'I10c setup password sukses');
  const setCookie = r.headers.get('set-cookie') || '';
  const m = setCookie.match(/kykloo_session=([^;]+)/);
  cookie = m ? 'kykloo_session=' + m[1] : '';
  assert(!!cookie, 'I10d cookie sesi diterima');

  // Tanpa cookie → 401.
  const savedCookie = cookie;
  cookie = '';
  r = await api('/api/update');
  assert(r.status === 401, 'I10e GET /api/update tanpa login → 401');
  cookie = savedCookie;

  // Cek manual → rilis mock tersedia. (Bisa 200 atau 429 bila cek background duluan.)
  r = await api('/api/update/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert(r.status === 200 || r.status === 429, 'I10f POST /api/update/check → 200/429 (throttle)');

  // Pastikan status eventually updateAvailable (cek background/mock).
  let st = null;
  for (let i = 0; i < 80; i++) {
    r = await api('/api/update');
    st = r.data;
    if (st && st.updateAvailable && st.latestVersion === '9.9.0') break;
    await sleep(150);
  }
  assert(st && st.updateAvailable === true && st.latestVersion === '9.9.0', 'I10g status update → v9.9.0 tersedia');
  assert(st.release && st.release.tarballUrl.includes('/tarball/'), 'I10h objek rilis mock lengkap');

  // SSE: snapshot awal terkirim.
  const sseBody = await new Promise((resolve) => {
    let buf = '';
    const req = http.get({ host: '127.0.0.1', port: APP_PORT, path: '/api/update/events', headers: { cookie } }, (res) => {
      res.on('data', (d) => {
        buf += String(d);
        if (buf.includes('\n\n')) { req.destroy(); resolve(buf); }
      });
      res.on('end', () => resolve(buf));
    });
    req.on('error', () => resolve(buf));
    setTimeout(() => { req.destroy(); resolve(buf); }, 4000);
  });
  assert(/^event: update\ndata: /m.test(sseBody) && sseBody.includes('"currentVersion":"' + EXPECTED_VERSION + '"'), 'I10i SSE /api/update/events → event update dengan snapshot');

  // Apply dengan versi salah → 409.
  r = await api('/api/update/apply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: '1.0.0' }) });
  assert(r.status === 409 && r.data.error && r.data.error.code === 'version_mismatch', 'I10j apply versi salah → 409 version_mismatch');

  // Snapshot data sebelum apply.
  const prePools = readFileSync(join(appDir, 'pools.json'));
  const preUsage = readFileSync(join(appDir, 'usage.jsonl'));
  const preEnv = readFileSync(join(appDir, '.env'));
  const preSettings = readFileSync(join(appDir, 'settings.json'));

  // Apply benar → 202, lalu restart ke server rilis v9.9.0.
  r = await api('/api/update/apply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert(r.status === 202 && r.data.accepted === true && r.data.version === '9.9.0', 'I10k POST /api/update/apply → 202 diterima');

  let newVersion = '';
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(BASE + '/health');
      const d = await res.json();
      if (d && d.version === '9.9.0') { newVersion = d.version; break; }
    } catch (e) { /* sedang restart */ }
    await sleep(300);
  }
  assert(newVersion === '9.9.0', 'I10l server restart dan /health melaporkan v9.9.0');

  // Server baru merespons endpoint update (versi minimal v9.9.0).
  r = await api('/api/update/status');
  assert(r.status === 200 && r.data.currentVersion === '9.9.0' && r.data.apply.status === 'done', 'I10m server baru melayani /api/update/status');

  // Verifikasi file & data setelah apply + restart.
  assert(readFileSync(join(appDir, 'server.js'), 'utf8') === RELEASE_SERVER_JS, 'I10n server.js versi baru terpasang');
  assert(readFileSync(join(appDir, 'lib', 'new-feature.js'), 'utf8').includes('fitur baru v9.9.0'), 'I10o file rilis baru terpasang');
  assert(readFileSync(join(appDir, 'lib', 'store.js'), 'utf8').length > 0, 'I10p file lama tak bernama tetap utuh');
  assert(readFileSync(join(appDir, 'pools.json')).equals(prePools), 'I10q pools.json tidak berubah setelah update');
  assert(readFileSync(join(appDir, 'usage.jsonl')).equals(preUsage), 'I10r usage.jsonl tidak berubah setelah update');
  assert(readFileSync(join(appDir, '.env')).equals(preEnv), 'I10s .env tidak berubah setelah update');
  assert(readFileSync(join(appDir, 'settings.json')).equals(preSettings), 'I10t settings.json (password) tidak berubah setelah update');
  const resultFile = upd.readUpdateResult(appDir);
  assert(resultFile && resultFile.ok === true && resultFile.toVersion === '9.9.0', 'I10u kykloo-update-result.json sukses di sandbox');

  // Hentikan server pengganti via PID file yang ditulisnya.
  try {
    const pidInfo = JSON.parse(readFileSync(join(SB, 'integration', 'kykloo.pid'), 'utf8'));
    if (pidInfo && pidInfo.pid) process.kill(pidInfo.pid, 'SIGTERM');
  } catch (e) { /* PID file belum tertulis — abaikan */ }
} catch (e) {
  assert(false, 'I10x integrasi tak terduga gagal: ' + (e && e.message || e));
  log(appLogs.join('').slice(-800));
} finally {
  try { app.kill('SIGKILL'); } catch (e) { /* abaikan */ }
  mockGitHub.close();
}

/* ============ ringkasan ============ */
log(`\n=== test-update: ${passed} PASS, ${failed} FAIL ===`);
rmSync(SB, { recursive: true, force: true });
if (failed > 0) process.exit(1);
