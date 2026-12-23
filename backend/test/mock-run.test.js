// End to end: the real app and poller against the mock BetBurger API over HTTP.
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/common/config/portal.js';
import { createApp } from '../src/server.js';
import { sleep } from '../src/projects/betburger/util.js';
import { testDb } from './db.js';

test('mock run: requests, opportunities, report and exports', async t => {
  const config = { ...loadConfig({ MOCK_BETBURGER: '1', MOCK_ERROR_RATE: '0' }), frontendDist: '/nonexistent' };
  const db = await testDb(t);
  const { app, poller } = await createApp({ config, db });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  config.prematchUrl = `${base}/mock/pr`;
  config.liveUrl = `${base}/mock/lv`;
  const api = async (path, method = 'GET', body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, json: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() };
  };
  try {
    const settings = (await api('/api/settings')).json;
    // A small page so follow-up requests always happen.
    const feeds = settings.feeds.map(f => ({ ...f, enabled: true, filterIds: [1], intervalSec: 1, perPage: 5, followUps: 1 }));
    assert.equal((await api('/api/settings', 'PUT', { feeds, budget: { maxRequestsPerHour: 36000, maxResultsPerMinute: 100000, rawRetentionDays: 0 } })).status, 200);
    assert.equal((await api('/api/settings', 'PUT', { feeds: [{ ...feeds[0], filterIds: [] }] })).status, 400);
    await api('/api/token', 'POST', { token: 'mock-token' });
    await api('/api/polling', 'POST', { running: true });
    poller.start();
    await sleep(7000);

    const status = (await api('/api/status')).json;
    assert.equal(status.mock, true);
    assert.equal(status.tokenStatus, 'ok');
    assert.ok(status.db.polls >= 8, `polls: ${status.db.polls}`);
    assert.ok(status.db.opportunities > 10);

    const live = (await api('/api/opportunities')).json.items;
    assert.ok(live.length > 0);
    assert.ok(live.some(o => o.referenceBookmaker === 'Pinnacle'));
    assert.ok(live.every(o => o.eventName.includes('Mock')));

    const report = (await api('/api/report')).json;
    assert.equal(report.feeds.length, 4);
    for (const f of report.feeds) {
      assert.ok(f.requests.total > 0, f.label);
      assert.ok(f.responseTimeMs.p50 > 0);
      // Measured at first sight, so later updates must not make it negative.
      assert.ok(f.timing.freshnessAtFirstSightSec.min >= 0, `${f.label} freshness ${f.timing.freshnessAtFirstSightSec.min}`);
    }
    assert.ok(report.feeds.every(f => f.cycles.followUpRequests > 0), 'follow-ups for full pages');

    const check = await api('/api/spot-checks', 'POST', { pinnacleOdds: 1.95, pinnacleOtherOdds: '1.95', softOdds: 2.05, softBookmaker: 'Stoiximan', found: 'no', event: 'x' });
    assert.equal(check.status, 201);
    assert.equal(check.json.expected, 'valuebet');
    assert.equal((await api('/api/report')).json.spotChecks.missRate, 1);

    const csv = (await api('/api/export/opportunities.csv')).json;
    assert.match(csv, /^feed,type,mode,sport/);
    const requests = (await api('/api/export/requests.csv')).json;
    assert.ok(!requests.includes('mock-token'));
  } finally {
    await poller.shutdown();
    server.close();
  }
});
