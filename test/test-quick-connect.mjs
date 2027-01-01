// test/test-quick-connect.mjs — test endpoint quick connect & key health
import { spawn } from 'child_process';
import { writeFileSync, rmSync, mkdirSync } from 'fs';
import { join } from 'path';

const PORT = 3997;
const TEST_DIR = '/tmp/opencode/kykloo-quick-connect-test';
const POOLS_PATH = join(TEST_DIR, 'pools.json');
const SETTINGS_PATH = join(TEST_DIR, 'settings.json');
const USAGE_PATH = join(TEST_DIR, 'usage.jsonl');

let server = null;
let passed = 0;
let failed = 0;

function log(msg) {
  console.log(msg);
}

function pass(msg) {
  passed++;
  log(`PASS  ${msg}`);
}

function fail(msg) {
  failed++;
  log(`FAIL  ${msg}`);
}

async function fetchJSON(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return res.json();
}

async function startServer() {
  mkdirSync(TEST_DIR, { recursive: true });
  writeFileSync(POOLS_PATH, JSON.stringify({ pools: {} }, null, 2));
  writeFileSync(SETTINGS_PATH, JSON.stringify({ tokens: {} }, null, 2));
  
  server = spawn('node', ['server.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(PORT),
      POOLS_PATH,
      SETTINGS_PATH,
      USAGE_PATH,
      KYKLOO_NO_TRAY: '1',
      UPDATE_CHECK_ENABLED: 'false',
      KYKLOO_PID_FILE: TEST_DIR + '/kykloo.pid'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  
  await new Promise(resolve => setTimeout(resolve, 2000));
}

function stopServer() {
  if (server) {
    server.kill('SIGTERM');
    server = null;
  }
  rmSync(TEST_DIR, { recursive: true, force: true });
}

async function testQuickConnectGet() {
  try {
    const data = await fetchJSON(`http://127.0.0.1:${PORT}/api/quick-connect`);
    if (!data.presets || !Array.isArray(data.presets)) {
      fail('GET /api/quick-connect: presets bukan array');
      return;
    }
    if (data.presets.length < 5) {
      fail(`GET /api/quick-connect: hanya ${data.presets.length} preset (harus >= 5)`);
      return;
    }
    const required = ['id', 'label', 'baseURL', 'models', 'icon'];
    for (const preset of data.presets) {
      for (const field of required) {
        if (!(field in preset)) {
          fail(`GET /api/quick-connect: preset ${preset.id || '?'} tidak punya field ${field}`);
          return;
        }
      }
    }
    pass(`GET /api/quick-connect: ${data.presets.length} preset valid`);
  } catch (e) {
    fail(`GET /api/quick-connect: ${e.message}`);
  }
}

async function testQuickConnectPost() {
  try {
    const data = await fetchJSON(`http://127.0.0.1:${PORT}/api/quick-connect`, {
      method: 'POST',
      body: JSON.stringify({
        presetId: 'deepseek',
        apiKey: 'sk-test-deepseek-123',
        model: 'deepseek-chat',
        poolName: 'test-deepseek'
      })
    });
    if (!data.ok) {
      fail('POST /api/quick-connect: ok tidak true');
      return;
    }
    if (!data.pool || data.pool.name !== 'test-deepseek') {
      fail('POST /api/quick-connect: pool.name salah');
      return;
    }
    if (data.pool.source !== 'deepseek') {
      fail('POST /api/quick-connect: pool.source bukan deepseek');
      return;
    }
    if (!data.pool.keys || data.pool.keys.length !== 1) {
      fail('POST /api/quick-connect: pool tidak punya 1 key');
      return;
    }
    if (data.pool.keys[0].value !== 'sk-test-deepseek-123') {
      fail('POST /api/quick-connect: key value salah');
      return;
    }
    pass('POST /api/quick-connect: pool deepseek dibuat dengan benar');
  } catch (e) {
    fail(`POST /api/quick-connect: ${e.message}`);
  }
}

async function testQuickConnectDuplicate() {
  try {
    await fetchJSON(`http://127.0.0.1:${PORT}/api/quick-connect`, {
      method: 'POST',
      body: JSON.stringify({
        presetId: 'deepseek',
        apiKey: 'sk-test-deepseek-456',
        poolName: 'test-deepseek'
      })
    });
    fail('POST /api/quick-connect: pool duplikat seharusnya ditolak (409)');
  } catch (e) {
    if (e.message.includes('409') || e.message.includes('sudah ada')) {
      pass('POST /api/quick-connect: pool duplikat ditolak dengan benar');
    } else {
      fail(`POST /api/quick-connect: error duplikat tidak diharapkan: ${e.message}`);
    }
  }
}

async function testQuickConnectMissingFields() {
  try {
    await fetchJSON(`http://127.0.0.1:${PORT}/api/quick-connect`, {
      method: 'POST',
      body: JSON.stringify({
        presetId: 'openai'
        // apiKey missing
      })
    });
    fail('POST /api/quick-connect: seharusnya reject tanpa apiKey');
  } catch (e) {
    if (e.message.includes('400') || e.message.includes('apiKey')) {
      pass('POST /api/quick-connect: reject tanpa apiKey dengan benar');
    } else {
      fail(`POST /api/quick-connect: error tanpa apiKey tidak diharapkan: ${e.message}`);
    }
  }
}

async function testPoolsContainQuickConnect() {
  try {
    const data = await fetchJSON(`http://127.0.0.1:${PORT}/api/pools`);
    if (!data.pools || !data.pools['test-deepseek']) {
      fail('GET /api/pools: pool test-deepseek tidak ada');
      return;
    }
    pass('GET /api/pools: pool dari quick connect tersimpan');
  } catch (e) {
    fail(`GET /api/pools: ${e.message}`);
  }
}

async function testQuickConnectLongName() {
  try {
    await fetchJSON(`http://127.0.0.1:${PORT}/api/quick-connect`, {
      method: 'POST',
      body: JSON.stringify({
        presetId: 'groq',
        apiKey: 'sk-test-len',
        poolName: 'x'.repeat(121)
      })
    });
    fail('POST /api/quick-connect: nama pool >120 seharusnya ditolak (400)');
  } catch (e) {
    if (e.message.includes('400') || /terlalu panjang|120/.test(e.message)) {
      pass('POST /api/quick-connect: nama pool >120 ditolak dengan benar');
    } else {
      fail(`POST /api/quick-connect: error panjang nama tidak diharapkan: ${e.message}`);
    }
  }
}

async function run() {
  log('=== TEST QUICK CONNECT ===');
  await startServer();
  
  await testQuickConnectGet();
  await testQuickConnectPost();
  await testQuickConnectDuplicate();
  await testQuickConnectMissingFields();
  await testQuickConnectLongName();
  await testPoolsContainQuickConnect();
  
  stopServer();
  
  log(`\n=== HASIL: ${passed} PASS, ${failed} FAIL ===`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(e => {
  log('ERROR: ' + e.message);
  stopServer();
  process.exit(1);
});