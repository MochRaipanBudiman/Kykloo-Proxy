// lib/metrics.js — metrics Prometheus text format, dipakai bersama server & proxy.
// Gauge/counter minimal yang berguna untuk dashboard Grafana/Prometheus.
function createMetricsHandler({ store, usage, version }) {
  return function metrics(req, res) {
    let pools = {};
    try { pools = store.read().pools; } catch (e) { /* pool rusak → gauge 0 */ }
    const now = Date.now();
    let keysTotal = 0, keysActive = 0;
    for (const p of Object.values(pools)) {
      const keys = p.keys || [];
      keysTotal += keys.length;
      keysActive += keys.filter(k => !k.cooldownUntil || k.cooldownUntil <= now).length;
    }
    let today = { requests: 0, errors: 0, total_tokens: 0 };
    try { today = usage.stats({ range: 'today' }).totals; } catch (e) { /* statistik gagal → 0 */ }
    const lines = [
      '# TYPE kykloo_uptime_seconds counter',
      `kykloo_uptime_seconds ${Math.round(process.uptime())}`,
      '# TYPE kykloo_pools gauge',
      `kykloo_pools ${Object.keys(pools).length}`,
      '# TYPE kykloo_keys gauge',
      `kykloo_keys_total ${keysTotal}`,
      `kykloo_keys_active ${keysActive}`,
      '# TYPE kykloo_requests counter',
      `kykloo_requests_today_total ${today.requests || 0}`,
      `kykloo_errors_today_total ${today.errors || 0}`,
      '# TYPE kykloo_tokens counter',
      `kykloo_tokens_today_total ${today.total_tokens || 0}`
    ];
    if (version) {
      lines.splice(0, 0, `# kykloo version ${version}`);
    }
    res.type('text/plain; version=0.0.4').send(lines.join('\n') + '\n');
  };
}

module.exports = { createMetricsHandler };