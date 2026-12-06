import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { basicAuth, homeOf, loginChecker, mayOpen, pageOf } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { Users, checkPassword, hashPassword } from '../src/users.js';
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
  assert.deepEqual(await call(mw, '1.1.1.1', 's3cret', 'boss'), { name: 'boss', isAdmin: true, pages: ['betburger', 'fanduel-sportsbook', 'fanduel-tipico'] });
  assert.equal(await call(mw, '1.1.1.1', 's3cret', 'any'), 401);
  assert.equal(await call(mw, '1.1.1.1', 'wrong', 'boss'), 401);
  assert.deepEqual(await call(mw, '1.1.1.1', 'hakan-pass', 'hakan'), { name: 'hakan', isAdmin: false, pages: ['betburger'] });
});

test('login setting: admin user first, then the old shared password, else none', () => {
  assert.deepEqual(loadConfig({ ADMIN_USER: 'boss', ADMIN_PASSWORD: 'p1', APP_PASSWORD: 'p2' }).login, { user: 'boss', password: 'p1' });
  assert.deepEqual(loadConfig({ ADMIN_USER: 'boss', APP_PASSWORD: 'p2' }).login, { user: '', password: 'p2' });
  assert.equal(loadConfig({}).login, null);
});

test('pages: which request belongs to which page, and who may open it', () => {
  const cases = {
    '/': 'betburger', '/assets/index.js': 'betburger', '/api/status': 'betburger', '/api/me': 'any', '/api/admin/users': 'admin',
    '/fanduel/': 'fanduel-sportsbook', '/fanduel/settings': 'admin', '/fanduel/settings/': 'admin', '/fanduel/settingsx': 'fanduel-sportsbook',
    '/fanduel-api/setting': 'admin', '/fanduel-api/setting/3': 'admin', '/fanduel-api/settings-x': 'fanduel-sportsbook', '/fanduel/extension-pack/files.json': 'admin',
    '/fanduel/extension': 'admin', '/fanduel/extension-pack/fanduel-sportsbook-extension.zip': 'admin', '/fanduel/extensionx': 'fanduel-sportsbook',
    '/fanduel/tipico': 'fanduel-tipico', '/fanduel/assets/index.js': 'fanduel',
    '/fanduel-api/dashboard': 'fanduel-sportsbook', '/fanduel-api/lines/compare': 'fanduel-tipico',
    '/fanduel-api/ext/clients': 'admin', '/fanduel-api/ext/clients/x/command': 'admin', '/fanduel-api/ext': 'admin',
    '/fanduel-api/extx': 'fanduel-sportsbook',
  };
  for (const [path, page] of Object.entries(cases)) assert.equal(pageOf(path), page, path);

  const hakan = { name: 'hakan', isAdmin: false, pages: ['betburger', 'fanduel-sportsbook'] };
  assert.equal(mayOpen(hakan, 'betburger'), true);
  assert.equal(mayOpen(hakan, 'fanduel-sportsbook'), true);
  assert.equal(mayOpen(hakan, 'fanduel'), true);
  assert.equal(mayOpen(hakan, 'fanduel-tipico'), false);
  assert.equal(mayOpen(hakan, 'admin'), false);
  assert.equal(mayOpen(hakan, 'any'), true);
  assert.equal(homeOf(hakan), '/');
  assert.equal(homeOf({ isAdmin: false, pages: ['fanduel-tipico'] }), '/fanduel/tipico');
  assert.equal(homeOf({ isAdmin: false, pages: [] }), null);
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
  await assert.rejects(users.save('hakan', { pages: ['nope'] }), /Pages must be/);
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

test('site: admin manages users, a user only reaches his pages, FanDuel data goes through the login', async t => {
  const db = await testDb(t);
  // A stand-in for the FanDuel server: echoes the path and whether a login header reached it.
  const fanduel = http.createServer((req, res) => res.end(JSON.stringify({ path: req.url, auth: Boolean(req.headers.authorization) })));
  await new Promise(r => fanduel.listen(0, '127.0.0.1', r));
  t.after(() => fanduel.close());
  const config = {
    ...loadConfig({ MOCK_BETBURGER: '1', ADMIN_USER: 'boss', ADMIN_PASSWORD: 'boss-pass-1' }),
    frontendDist: '/nonexistent', fanduelDist: '/nonexistent', fanduelApiUrl: `http://127.0.0.1:${fanduel.address().port}`,
  };
  const { app, poller } = await createApp({ config, db });
  t.after(() => poller.shutdown?.());
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const as = (u, p) => ({ authorization: `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}` });
  const boss = as('boss', 'boss-pass-1');
  const hakan = as('hakan', 'hakan-pass');
  const req = (path, headers, init = {}) => fetch(base + path, { redirect: 'manual', ...init, headers: { ...headers, ...init.headers } });

  assert.equal((await req('/api/me', {})).status, 401);
  assert.deepEqual(await (await req('/api/me', boss)).json(), { name: 'boss', isAdmin: true, pages: ['betburger', 'fanduel-sportsbook', 'fanduel-tipico'] });
  const put = await req('/api/admin/users/hakan', boss, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pages: ['betburger', 'fanduel-sportsbook'], password: 'hakan-pass' }),
  });
  assert.equal(put.status, 200);
  const bad = await req('/api/admin/users/boss', boss, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pages: [] }) });
  assert.equal(bad.status, 400);

  assert.deepEqual(await (await req('/api/me', hakan)).json(), { name: 'hakan', isAdmin: false, pages: ['betburger', 'fanduel-sportsbook'] });
  assert.equal((await req('/api/status', hakan)).status, 200);
  assert.equal((await req('/api/admin/users', hakan)).status, 403);
  assert.deepEqual(await (await req('/fanduel-api/dashboard?threshold=0', hakan)).json(), { path: '/dashboard?threshold=0', auth: false });
  assert.equal((await req('/fanduel-api/lines/compare', hakan)).status, 403);
  const page = await req('/fanduel/tipico', hakan, { headers: { accept: 'text/html' } });
  assert.deepEqual([page.status, page.headers.get('location')], [302, '/']);
  assert.equal((await req('/fanduel-api/lines/compare', boss)).status, 200);
});
