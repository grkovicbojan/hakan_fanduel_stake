import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createCollectorApp } from '../src/common/collectors/app.js';

test('extension intake accepts collector requests but has no private or project read routes', async t => {
  const server = createCollectorApp(async () => []).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, method = 'GET') => fetch(base + path, { method });
  for (const path of ['/', '/api/me', '/ext/clients', '/setting', '/lines/compare', '/lines/phase-2/board', '/dashboard', '/alert']) {
    assert.equal((await request(path)).status, 404, path);
  }
  assert.equal((await request('/ext/clients/test/command', 'POST')).status, 404);
  assert.equal((await request('/lines/collect', 'POST')).status, 401);
  assert.equal((await request('/ext/heartbeat', 'POST')).status, 401);
  assert.equal((await request('/api/health', 'POST')).status, 200);
});
