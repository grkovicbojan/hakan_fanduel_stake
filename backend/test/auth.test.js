import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pool } from '../src/common/db/pool.js';
import { Monitor } from '../src/projects/tipico-phase-2/monitor.js';
import test from 'node:test';
import { basicAuth, loginChecker, mayOpen, pageOf } from '../src/common/auth.js';
import { loadConfig } from '../src/common/config/portal.js';
import { createApp } from '../src/server.js';
import { Users, checkPassword, hashPassword } from '../src/common/users.js';
import { testDb } from './db.js';

async function call(mw, ip, password, user = 'any') {
  const req = { ip, headers: password == null ? {} : { authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` } };
  const res = { code: 200, headers: {}, set(k, v) { if (typeof k === 'string') this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, send() { return this; } };
  let passed = false;
  await mw(req, res, () => { passed = true; });
  return passed ? req.user : res.code;
}

test('shared password (no admin name): any user name, ten wrong guesses lock the address out', async () => {
  let t = 0;
  const mw = basicAuth(loginChecker({ user: '', password: 's3cret' }), () => t);
  assert.equal(await call(mw, '1.1.1.1', null), 401);
  assert.equal((await call(mw, '1.1.1.1', 's3cret')).isAdmin, true);
  for (let i = 0; i < 10; i++) assert.equal(await call(mw, '1.1.1.1', 'guess'), 401);
  assert.equal(await call(mw, '1.1.1.1', 's3cret'), 429);
  assert.equal((await call(mw, '2.2.2.2', 's3cret')).isAdmin, true);
  t = 16 * 60_000;
  assert.equal((await call(mw, '1.1.1.1', 's3cret')).isAdmin, true);
});

test('admin login: user name and password must both match; other names go to the user list', async () => {
  const users = { verify: async (n, p) => (n === 'hakan' && p === 'hakan-pass' ? { name: 'hakan', isAdmin: false, pages: ['betburger'] } : null) };
  const mw = basicAuth(loginChecker({ user: 'boss', password: 's3cret' }, users));
  assert.deepEqual(await call(mw, '1.1.1.1', 's3cret', 'boss'), { name: 'boss', isAdmin: true, pages: ['betburger', 'fanduel-sportsbook', 'fanduel-tipico', 'fanduel-tipico-phase-2'] });
  assert.equal(await call(mw, '1.1.1.1', 's3cret', 'any'), 401);
  assert.equal(await call(mw, '1.1.1.1', 'wrong', 'boss'), 401);
  assert.deepEqual(await call(mw, '1.1.1.1', 'hakan-pass', 'hakan'), { name: 'hakan', isAdmin: false, pages: ['betburger'] });
});

test('login setting: admin user first, then the old shared password, else none', () => {
  assert.deepEqual(loadConfig({ ADMIN_USER: 'boss', ADMIN_PASSWORD: 'p1', APP_PASSWORD: 'p2' }).login, { user: 'boss', password: 'p1' });
  assert.deepEqual(loadConfig({ ADMIN_USER: 'boss', APP_PASSWORD: 'p2' }).login, { user: '', password: 'p2' });
  assert.equal(loadConfig({}).login, null);
});

test('project routes, shared resources and administrator boundaries', () => {
  const cases = {
    '/': 'any', '/assets/index.js': 'any', '/betburger': 'betburger', '/admin/users': 'admin', '/admin/extensions': 'admin',
    '/sportsbook': 'fanduel-sportsbook', '/sportsbook/alerts': 'fanduel-sportsbook', '/sportsbook/settings': 'admin',
    '/tipico-phase-1': 'fanduel-tipico', '/tipico-phase-2': 'fanduel-tipico-phase-2',
    '/fanduel/tipico/phase-2': 'fanduel-tipico-phase-2', '/fanduel/tipico/phase-2-push.js': 'fanduel-tipico-phase-2',
    '/fanduel-api/lines/phase-2/board': 'fanduel-tipico-phase-2', '/fanduel-api/lines/phase-2/': 'fanduel-tipico-phase-2',
    '/fanduel-api/lines/PHASE-2/history': 'fanduel-tipico-phase-2', '/API/Admin/users': 'admin', '/api/status': 'betburger', '/api/me': 'any', '/api/admin/users': 'admin',
    '/fanduel/': 'fanduel-sportsbook', '/fanduel/settings': 'admin', '/fanduel/settings/': 'admin', '/fanduel/settingsx': 'unknown',
    '/fanduel-api/setting': 'admin', '/fanduel-api/setting/3': 'admin', '/fanduel-api/settings-x': 'fanduel-sportsbook', '/fanduel/extension-pack/files.json': 'admin',
    '/fanduel/extension': 'admin', '/fanduel/extension-pack/fanduel-sportsbook-extension.zip': 'admin', '/fanduel/extensionx': 'unknown',
    '/fanduel/tipico': 'fanduel-tipico', '/fanduel/assets/index.js': 'unknown',
    '/fanduel-api/dashboard': 'fanduel-sportsbook', '/fanduel-api/lines/compare': 'fanduel-tipico',
    '/fanduel-api/ext/clients': 'admin', '/fanduel-api/ext/clients/x/command': 'admin', '/fanduel-api/ext': 'admin',
    '/fanduel-api/extx': 'fanduel-sportsbook',
  };
  for (const [path, page] of Object.entries(cases)) assert.equal(pageOf(path), page, path);

  const hakan = { name: 'hakan', isAdmin: false, pages: ['betburger', 'fanduel-sportsbook'] };
  assert.equal(mayOpen(hakan, 'betburger'), true);
  assert.equal(mayOpen(hakan, 'fanduel-sportsbook'), true);
  assert.equal(mayOpen(hakan, 'any'), true);
  assert.equal(mayOpen(hakan, 'fanduel-tipico'), false);
  assert.equal(mayOpen(hakan, 'admin'), false);
  assert.equal(mayOpen(hakan, 'any'), true);
  assert.equal(mayOpen({isAdmin: false, pages: []}, pageOf('/')), true);
  assert.equal(mayOpen({isAdmin: false, pages: []}, pageOf('/betburger')), false);
});

test('passwords are hashed with scrypt and checked', async () => {
  const h = await hashPassword('correct horse');
  assert.match(h, /^scrypt\$/);
  assert.equal(await checkPassword('correct horse', h), true);
  assert.equal(await checkPassword('wrong horse', h), false);
  assert.equal(await checkPassword('x', null), false);
});

test('users in the database: save, verify, change pages, no password = no login, remove', async t => {
  const db = await testDb(t);
  const users = new Users(db);
  await assert.rejects(users.save('a', { pages: [] }), /User name/);
  await assert.rejects(users.save('hakan', { pages: ['nope'] }), /Projects must be/);
  await assert.rejects(users.save('hakan', { pages: [], password: 'short' }), /at least 8/);

  const saved = await users.save('Hakan', { pages: ['betburger', 'fanduel-sportsbook'] });
  assert.deepEqual([saved.name, saved.pages, saved.hasPassword], ['hakan', ['betburger', 'fanduel-sportsbook'], false]);
  assert.equal(await users.verify('hakan', ''), null);

  await users.save('hakan', { pages: ['betburger', 'fanduel-sportsbook'], password: 'hakan-pass' });
  assert.deepEqual(await users.verify('HAKAN', 'hakan-pass'), { name: 'hakan', isAdmin: false, pages: ['betburger', 'fanduel-sportsbook'] });
  assert.equal(await users.verify('hakan', 'wrong-pass'), null);

  await users.save('hakan', { pages: ['betburger'] }); // password kept, pages replaced
  assert.deepEqual((await users.verify('hakan', 'hakan-pass')).pages, ['betburger']);
  assert.equal((await users.list()).length, 1);
  assert.equal(await users.remove('hakan'), true);
  assert.equal(await users.verify('hakan', 'hakan-pass'), null);
});

// Exercise the real routers with an empty collector store, never the operating DB.
async function portalFixture(t, config, db) {
  t.mock.method(pool, 'query', async () => ({ rows: [], rowCount: 0 }));
  const monitor = new Monitor(() => {});
  monitor.ready = true;
  monitor.keys = { publicKey: 'test' };
  return createApp({ config, db, monitor });
}

test('site: admin manages users, a user only reaches his pages, FanDuel data goes through the login', async t => {
  const db = await testDb(t);
  const config = loadConfig({ MOCK_BETBURGER: '1', ADMIN_USER: 'boss', ADMIN_PASSWORD: 'boss-pass-1' });
  const { app, poller } = await portalFixture(t, config, db);
  t.after(() => poller.shutdown?.());
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const as = (u, p) => ({ authorization: `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}` });
  const boss = as('boss', 'boss-pass-1');
  const hakan = as('hakan', 'hakan-pass');
  const req = (path, headers, init = {}) => fetch(base + path, { redirect: 'manual', ...init, headers: { ...headers, ...init.headers } });

  assert.equal((await req('/api/me', {})).status, 401);
  assert.deepEqual(await (await req('/api/me', boss)).json(), { name: 'boss', isAdmin: true, pages: ['betburger', 'fanduel-sportsbook', 'fanduel-tipico', 'fanduel-tipico-phase-2'] });
  const put = await req('/api/admin/users/hakan', boss, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pages: ['betburger', 'fanduel-sportsbook'], password: 'hakan-pass' }),
  });
  assert.equal(put.status, 200);
  const bad = await req('/api/admin/users/boss', boss, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pages: [] }) });
  assert.equal(bad.status, 400);

  assert.deepEqual(await (await req('/api/me', hakan)).json(), { name: 'hakan', isAdmin: false, pages: ['betburger', 'fanduel-sportsbook'] });
  assert.equal((await req('/api/status', hakan)).status, 200);
  assert.equal((await req('/api/admin/users', hakan)).status, 403);
  const dashboard = await (await req('/fanduel-api/dashboard?threshold=0', hakan)).json();
  assert.equal(dashboard.threshold, 0);
  assert.deepEqual(dashboard.rows, []);
  assert.equal((await req('/fanduel-api/lines/compare', hakan)).status, 403);
  assert.equal((await req('/fanduel-api/lines/phase-2/board', hakan)).status, 403);
  const board = await req('/fanduel-api/lines/phase-2/board', { ...boss, 'x-p2-user': 'spoof', 'x-p2-admin': '0' });
  assert.equal((await board.json()).admin, true);
  const page = await req('/fanduel/tipico', hakan, { headers: { accept: 'text/html' } });
  assert.deepEqual([page.status, page.headers.get('location')], [302, '/']);
  assert.equal((await req('/fanduel-api/lines/compare', boss)).status, 200);
});

test('the four grants are independent for all 16 combinations, including existing Tipico users', async t => {
  const db = await testDb(t);
  const root = await mkdtemp(join(tmpdir(), 'project-access-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fd = root;
  await mkdir(join(fd, 'tipico'), { recursive: true });
  await mkdir(join(fd, 'extension-pack'));
  await writeFile(join(root, 'index.html'), 'portal');
  await writeFile(join(fd, 'tipico', 'phase-2-push.js'), 'worker');
  await writeFile(join(fd, 'extension-pack', 'files.json'), 'admin');
  const config = {
    ...loadConfig({ MOCK_BETBURGER: '1', ADMIN_USER: 'owner', ADMIN_PASSWORD: 'secret-admin' }),
    frontendDist: root, extensionDist: join(root, 'extension-pack')
  };
  const { app, poller, pushAccess } = await portalFixture(t, config, db);
  t.after(() => poller.shutdown?.());
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + server.address().port;
  const call = (path, { admin = false, body, headers = {}, method } = {}) => fetch(url + path, {
    method: method || (body ? 'PUT' : 'GET'), redirect: 'manual',
    headers: { authorization: 'Basic ' + Buffer.from(admin ? 'owner:secret-admin' : 'member:visible-demo').toString('base64'),
      'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body)
  });
  const cases = [
    ['betburger', '/betburger', '/api/status'],
    ['fanduel-sportsbook', '/sportsbook', '/fanduel-api/dashboard'],
    ['fanduel-tipico', '/tipico-phase-1', '/fanduel-api/lines/compare?book=tipico'],
    ['fanduel-tipico-phase-2', '/tipico-phase-2', '/fanduel-api/lines/phase-2/board']
  ];
  const change = async (pages, password) => {
    const response = await call('/api/admin/users/member', { admin:true, body:{ pages, password } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).pages, pages);
  };
  const audience = async () => [...await pushAccess(['owner','member','removed'])].sort();
  const adminUsers = await (await call('/api/admin/users', { admin:true })).json();
  assert.deepEqual(adminUsers.pages.map(p => p.id), cases.map(c => c[0]));
  await change(['fanduel-tipico'], 'visible-demo');
  assert.equal((await call('/tipico-phase-2', {headers:{accept:'text/html'}})).headers.get('location'), '/');
  for (let mask=0;mask<16;mask++) {
    const pages = cases.filter((_, i) => mask & (1 << i)).map(c => c[0]);
    await change(pages);
    assert.deepEqual((await (await call('/api/me')).json()).pages,pages);
    assert.equal(await (await call('/')).text(),'portal');
    for (const [id, path, endpoint] of cases) {
      const expected = pages.includes(id) ? 200 : 403;
      assert.equal((await call(path)).status,expected,mask+' '+path);
      const result = await call(endpoint, {headers:{'x-p2-admin':'1','x-p2-user':'owner'}});
      assert.equal(result.status,expected,mask+' '+endpoint);
      if (expected===200 && id==='fanduel-tipico-phase-2') assert.equal((await result.json()).admin,false);
    }
    assert.equal((await call('/fanduel/tipico/phase-2-push.js')).status, mask & 8 ? 200 : 403);
    assert.equal((await call('/fanduel-api/lines/phase-2/history')).status, mask & 8 ? 200 : 403);
    assert.deepEqual(await audience(),mask & 8 ? ['member','owner'] : ['owner']);
  }
  for (const path of ['/admin/users','/api/admin/users','/admin/extensions','/sportsbook/settings',
    '/fanduel/extension-pack/files.json','/fanduel-api/ext/clients','/fanduel-api/setting']) {
    assert.equal((await call(path)).status,403,path);
    assert.equal((await call(path,{admin:true})).status,200,path);
  }
  for (const [old, current] of [['/fanduel/', '/sportsbook'],['/fanduel/tipico','/tipico-phase-1'],
    ['/fanduel/tipico/phase-2?player=Test&view=moves','/tipico-phase-2?player=Test&view=moves']]) {
    const response = await call(old);
    assert.equal(response.status,302);
    assert.equal(response.headers.get('location'),current);
  }
  const stream = await call('/fanduel-api/lines/phase-2/events');
  const reader = stream.body.getReader();
  assert.equal((await reader.read()).done,false);
  await change(['fanduel-tipico']);
  assert.equal((await reader.read()).done,true);
  assert.equal((await call('/fanduel/tipico/phase-2')).status,403);
  assert.equal((await call('/api/admin/users/member',{admin:true,method:'DELETE'})).status,200);
  assert.equal((await call('/api/me')).status,401);
  assert.deepEqual(await audience(),['owner']);
});
