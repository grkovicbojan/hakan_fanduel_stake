import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pool } from '../src/common/db/pool.js';
import { Monitor } from '../src/projects/tipico-phase-2/monitor.js';
import test from 'node:test';
import { loginChecker, mayOpen, pageOf } from '../src/common/auth.js';
import { throttledLogin } from '../src/common/sessions.js';
import { loadConfig } from '../src/common/config/portal.js';
import { createApp } from '../src/server.js';
import { Users, checkPassword, hashPassword } from '../src/common/users.js';
import { testDb } from './db.js';

const portalHeaders = { 'x-portal-request': '1', 'content-type': 'application/json' };
async function login(base, name, password) {
  const res = await fetch(base + '/api/login', {
    method: 'POST', headers: portalHeaders, body: JSON.stringify({ name, password })
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  return { cookie: cookie.split(';')[0], ...portalHeaders };
}

test('shared password: login rate limit applies to a client for 15 minutes', async () => {
  let t = 0;
  const check = throttledLogin(loginChecker({ user: '', password:'s3cret' }), () => t);
  assert.ok((await check('a','user','s3cret')).user.isAdmin);
  for (let i=0;i<10;i++) assert.equal((await check('a','user','wrong')).user,null);
  assert.equal((await check('a','user','s3cret')).retry,900);
  assert.ok((await check('b','user','s3cret')).user.isAdmin);
  t=16*60000;
  assert.ok((await check('a','user','s3cret')).user.isAdmin);
});

test('admin credentials and ordinary user credentials are distinguished', async () => {
  const users = { verify: async (n, p) => n === 'hakan' && p === 'hakan-pass' ?
    { name: 'hakan', isAdmin: false, pages: ['betburger'] } : null };
  const check = loginChecker({ user:'boss', password:'s3cret' },users);
  assert.ok((await check('boss','s3cret')).isAdmin);
  assert.equal(await check('other','s3cret'), null);
  assert.equal(await check('boss','wrong'),null);
  assert.deepEqual(await check('hakan','hakan-pass'),{name:'hakan',isAdmin:false,pages:['betburger']});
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
  await assert.rejects(users.save('hakan', { pages: ['phase2-advanced-analysis'] }), /Projects must be/);
  const grant=['fanduel-tipico-phase-2','phase2-advanced-analysis'];
  assert.deepEqual((await users.save('researcher',{pages:grant})).pages,grant);
  await users.remove('researcher');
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
  const boss = await login(base,'boss','boss-pass-1');
  const req = (path, headers, init = {}) => fetch(base + path, { redirect: 'manual', ...init, headers: { ...headers, ...init.headers } });

  assert.equal((await req('/api/me', {})).status, 401);
  assert.deepEqual(await (await req('/api/me', boss)).json().then(({sessionId,...account}) => account), { name: 'boss', isAdmin: true, pages: ['betburger', 'fanduel-sportsbook', 'fanduel-tipico', 'fanduel-tipico-phase-2', 'nba-performance'] });
  const put = await req('/api/admin/users/hakan', boss, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pages: ['betburger', 'fanduel-sportsbook'], password: 'hakan-pass' }),
  });
  assert.equal(put.status, 200);
  const hakan = await login(base, 'hakan', 'hakan-pass');
  const bad = await req('/api/admin/users/boss', boss, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pages: [] }) });
  assert.equal(bad.status, 400);

  assert.deepEqual(await (await req('/api/me', hakan)).json().then(({sessionId,...account}) => account), { name: 'hakan', isAdmin: false, pages: ['betburger', 'fanduel-sportsbook'] });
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

test('the five grants are independent for all 32 combinations, including existing Tipico users', async t => {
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
  const owner = await login(url, 'owner', 'secret-admin');
  let member;
  const call = (path, { admin = false, body, headers = {}, method } = {}) => fetch(url + path, {
    method: method || (body ? 'PUT' : 'GET'), redirect: 'manual',
    headers: { ...(admin ? owner : member), ...headers }, body: body && JSON.stringify(body)
  });
  const cases = [
    ['betburger', '/betburger', '/api/status'],
    ['fanduel-sportsbook', '/sportsbook', '/fanduel-api/dashboard'],
    ['fanduel-tipico', '/tipico-phase-1', '/fanduel-api/lines/compare?book=tipico'],
    ['fanduel-tipico-phase-2', '/tipico-phase-2', '/fanduel-api/lines/phase-2/board'],
    ['nba-performance','/performance','/api/performance/access']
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
  member = await login(url, 'member', 'visible-demo');
  assert.equal((await call('/tipico-phase-2', {headers:{accept:'text/html'}})).headers.get('location'), '/');
  for (let mask=0;mask<32;mask++) {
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
    assert.equal((await call('/fanduel-api/lines/phase-2/line-history?game=123&player=test')).status, mask & 8 ? 404 : 403);
    assert.equal((await call('/fanduel-api/lines/phase-2/line-history?game=123&player=test&market=pra')).status,403);
    assert.equal((await call('/api/performance/settings',{method:'POST',body:{}})).status,403);
    if (!(mask & 16)) {
      for (const path of ['/api/performance/report','/api/performance/bets/1','/api/performance/picks'])
        assert.equal((await call(path)).status,403);
      assert.equal((await call('/api/performance/track',{method:'POST',body:{}})).status,403);
    }
    assert.deepEqual(await audience(),mask & 8 ? ['member','owner'] : ['owner']);
  }
  for (const path of ['/admin/users','/api/admin/users','/admin/extensions','/sportsbook/settings',
    '/admin/telegram','/admin/whatsapp','/admin/notifications','/api/admin/destinations','/api/admin/notifications','/api/admin/whatsapp',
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
  const channels = {push:false,telegram:false,whatsapp:false};
  const permissions = '/api/admin/users/member/channels';
  assert.equal((await call(permissions,{body:channels})).status,403);
  assert.equal((await call(permissions,{admin:true,body:channels})).status,200);
  assert.deepEqual(await audience(),['owner']);
  assert.equal((await call('/api/admin/notifications/1/retry',{admin:true,method:'POST',body:{}})).status,400);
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

test('server sessions: no Basic fallback, protected writes, individual and global logout, revocation and expiry', async t => {
  const db = await testDb(t);
  const config = loadConfig({ MOCK_BETBURGER:'1', ADMIN_USER:'boss', ADMIN_PASSWORD:'test-admin' });
  const { app, poller, pushDevices } = await portalFixture(t, config, db);
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>{server.closeAllConnections();server.close();poller.shutdown();});
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (path,headers={},method='GET',body) => fetch(base+path,{headers,method,redirect:'manual',body:body&&JSON.stringify(body)});
  const get = async (path,headers) => (await send(path,headers)).json();
  const admin=await login(base,'boss','test-admin');
  const update = (password) => send('/api/admin/users/demo',admin,'PUT',{password,pages:['fanduel-tipico-phase-2']});
  assert.equal((await update('password1')).status,200);
  const first=await login(base,'demo','password1'), second=await login(base,'demo','password1');
  assert.notEqual(first.cookie,second.cookie);
  assert.equal((await send('/api/me',{authorization:'Basic '+Buffer.from('demo:password1').toString('base64')})).status,401);
  const redirect=await send('/tipico-phase-2?view=moves',{accept:'text/html'});
  assert.equal(redirect.status,302);
  assert.equal(redirect.headers.get('location'),'/login?next=%2Ftipico-phase-2%3Fview%3Dmoves');
  assert.equal((await send('/api/login',{'content-type':'application/json'},'POST',{name:'demo',password:'password1'})).status,403);
  assert.equal((await send('/api/login',portalHeaders,'POST',{name:'demo',password:'incorrect'})).status,401);
  assert.equal((await send('/api/logout',{cookie:first.cookie},'POST')).status,403);
  assert.equal((await send('/api/logout',{...first,'sec-fetch-site':'cross-site'},'POST')).status,403);
  const sessions=await get('/api/sessions',first);
  assert.equal(sessions.sessions.length,2);
  assert.equal(sessions.sessions[0].current,true);
  assert.ok(!JSON.stringify(sessions).includes('token_hash'));
  const device={endpoint:'mock',account:'demo',session_id:sessions.sessions[0].id};
  assert.ok((await pushDevices([device])).has('mock'));
  const adminId=(await get('/api/me',admin)).sessionId;
  await send('/api/sessions/'+adminId,first,'DELETE');
  assert.equal((await send('/api/me',admin)).status,200);
  await send('/api/sessions/'+sessions.sessions[1].id,first,'DELETE');
  assert.equal((await send('/api/me',second)).status,401);
  assert.equal((await send('/api/me',first)).status,200);
  const stream = await send('/fanduel-api/lines/phase-2/events',first);
  const reader = stream.body.getReader();
  assert.equal((await reader.read()).done,false);
  const out=await send('/api/logout',first,'POST');
  assert.match(out.headers.get('set-cookie'),/Expires=Thu, 01 Jan 1970/i);
  assert.equal((await reader.read()).done,true);
  assert.equal((await send('/api/me',first)).status,401);
  assert.equal((await pushDevices([device])).size,0);
  const a=await login(base,'demo','password1'), b=await login(base,'demo','password1');
  await send('/api/logout-all',a,'POST');
  for (const h of [a,b]) assert.equal((await send('/api/me',h)).status,401);
  const c=await login(base,'demo','password1');
  assert.equal((await send('/api/admin/users/demo/logout',c,'POST')).status,403);
  await send('/api/admin/users/demo/logout',admin,'POST');
  assert.equal((await send('/api/me',c)).status,401);
  const d=await login(base,'demo','password1');
  await update('password2');
  assert.equal((await send('/api/me',d)).status,401);
  const e=await login(base,'demo','password2');
  await db.query("UPDATE portal_sessions SET expires_at=now()-interval '1 second' WHERE account='demo'");
  assert.equal((await send('/api/me',e)).status,401);
  const secure=await send('/api/login',{...portalHeaders,'x-forwarded-proto':'https'},'POST',{name:'boss',password:'test-admin'});
  assert.match(secure.headers.get('set-cookie'),/; Secure;/i);
  config.login.password='new-admin-password';
  assert.equal((await send('/api/me',admin)).status,401);
});

test('Telegram: admin-only per-account settings, private lookup, test delivery and access revocation', async t => {
  const db = await testDb(t);
  const dir = await mkdtemp(join(tmpdir(), 'portal-bots-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = loadConfig({ MOCK_BETBURGER: '1', ADMIN_USER: 'boss', ADMIN_PASSWORD: 'boss-pass-1' });
  config.telegramKeyFile = join(dir, 'telegram.key');
  const code = 'dd3311aaeef02233';
  const token = '123456:' + 'a'.repeat(35);
  const other = '76666:' + 'b'.repeat(35);
  const calls = [];
  let failing = false;
  const telegramFetch = async (url, opts) => {
    if (failing) throw Error('Request failed: ' + url);
    assert.equal(opts.redirect, 'error');
    if (url.endsWith('/getUpdates')) {
      assert.equal(opts.body, undefined);
      const message = (id, text, age = 0) => ({ message: { text, chat: { id }, date: Date.now()/1000 - age } });
      return { ok: true, json: async () => ({ ok: true, result: [
        message(100,'unrelated'), message(200,'/start ' + code, 700), message(-123,'/start ' + code)
      ] }) };
    }
    calls.push({ url, chat: opts.body.get('chat_id'), text: opts.body.get('text') });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  t.mock.method(pool, 'query', async () => ({ rows: [], rowCount: 0 }));
  const monitor = new Monitor(() => {});
  monitor.ready = true;
  monitor.keys = { publicKey: 'test' };
  const { app, poller } = await createApp({ db, config, monitor, telegramFetch });
  t.after(() => poller.shutdown?.());
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const boss = await login(base, 'boss', 'boss-pass-1');
  const users = new Users(db);
  const pages = ['fanduel-tipico-phase-2'];
  await users.save('member', { password: 'member-password', pages });
  const member = await login(base, 'member', 'member-password');
  const request = async (path, method = 'GET', body, expected = 200, headers = boss) => {
    const res = await fetch(base + '/api/admin/telegram' + path, { headers, method, body: JSON.stringify(body) });
    const text = await res.text();
    assert.equal(text.includes(token) || text.includes(other) || text.includes('sealed_token'), false);
    assert.equal(res.status, expected, text);
    if (expected === 200) assert.match(res.headers.get('cache-control'), /no-store/);
    return JSON.parse(text);
  };
  const settings = { token, chat: '-123', events: ['movement'], enabled: false };
  assert.equal((await request('/member')).hasToken, false);
  await request('/absent', 'PUT', settings, 400);
  await request('/member', 'PUT', { ...settings, token: 'invalid/path' }, 400);
  await request('/member', 'PUT', { ...settings, chat: '' }, 400);
  await request('/member', 'PUT', { ...settings, events: ['restored'] }, 400);
  await request('/member', 'PUT', { ...settings, token: '' }, 400);
  for (const [path, method] of [['/member','GET'],['/member','PUT'],['/member','DELETE'],['/member/test','POST'],['/lookup','POST'],['','GET']]) {
    await request(path, method, method === 'GET' ? undefined : settings, 403, member);
  }
  assert.deepEqual(await request('/lookup', 'POST', { token, code }), { chat: '-123' });
  await request('/lookup', 'POST', { token, code: '0'.repeat(16) }, 400);
  assert.equal((await request('/member', 'PUT', settings)).hasToken, true);
  const stored = (await db.query('SELECT sealed_token FROM account_telegram')).rows[0];
  assert.equal(stored.sealed_token.includes(token), false);
  await request('/member/test', 'POST', {}, 400);
  assert.equal(calls.length, 0);
  await request('/member/test', 'POST', { confirmed: true, chat: '999' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].chat, '-123');
  assert.match(calls[0].text, /test message/);
  failing = true;
  await request('/member/test', 'POST', { confirmed: true }, 400);
  failing = false;
  await request('', 'PUT', { ...settings, token: other, chat: '222', enabled: true, events: ['alt'] });
  await request('/test', 'POST', { confirmed: true });
  assert.equal(calls[1].chat, '222');
  assert.equal(calls[1].url, 'https://api.telegram.org/bot' + other + '/sendMessage');
  const board = headers => fetch(base + '/fanduel-api/lines/phase-2/board', { headers }).then(r => r.json());
  assert.ok((await board(boss)).destinations.includes('my bot'));
  assert.deepEqual((await board(member)).destinations, []);
  const channel = {token:other,chat:'333',enabled:false,minimum:10,margin:6,events:['identical']};
  await request('/~premium','PUT',channel,403,member);
  const premium = await request('/~premium','PUT',channel);
  assert.equal(premium.minimum,10);
  assert.equal(premium.margin,6);
  assert.ok((await board(boss)).destinations.includes('premium'));
  assert.equal((await board(member)).premium,null);
  await request('-access/member','PUT',{enabled:true},403,member);
  await request('-access/member','PUT',{enabled:true});
  assert.equal((await board(member)).premium.rules.minimum,10);
  await request('-access/member','PUT',{enabled:false});
  assert.equal((await board(member)).premium,null);
  await request('/~premium','DELETE');
  const alertsUrl=base+'/fanduel-api/lines/phase-2/telegram';
  const myBot=await (await fetch(alertsUrl,{headers:member})).json();
  assert.ok(myBot.configured && !myBot.chat && !myBot.token);
  const changed=await fetch(alertsUrl,{method:'POST',headers:{...member,'x-phase-2':'1'},
    body:JSON.stringify({events:['watch'],enabled:false,token:other,chat:'444'})});
  assert.deepEqual((await changed.json()).events,['watch']);
  assert.equal((await request('/member')).chat,'-123');
  const { AccountBots } = await import('../src/projects/tipico-phase-2/accountBots.js');
  const { dispatch } = await import('../src/projects/tipico-phase-2/notify.js');
  const bots = new AccountBots(db, 'boss', config.telegramKeyFile, telegramFetch);
  for (const channel of ['INTERNAL','PREMIUM']) {
    const key = 'P2_' + channel + '_EVENTS';
    const before = process.env[key];
    process.env[key] = '';
    t.after(() => { if (before == null) delete process.env[key]; else process.env[key] = before; });
  }
  const row = { game: 'A vs B', player: 'Player', fdLine: 11.5 };
  const send = (fields = {}) => dispatch({ type: 'movement', at: new Date(), row, ...fields }, {}, undefined, undefined, bots);
  await send();
  assert.equal(calls.length, 2);
  await request('/member', 'PUT', { ...settings, enabled: true, token: '', chat: '-555' });
  await send({ account: 'member', type: 'restored' });
  await send({ row: { ...row, model: true } });
  await send({ row: { ...row, expires: Date.now() - 100 } });
  await send({ type: 'new' });
  assert.equal(calls.length, 2);
  await send();
  await send({ type: 'alt' });
  assert.deepEqual(calls.slice(2).map(c => c.chat), ['-555', '222']);
  assert.equal(calls[2].url, 'https://api.telegram.org/bot' + token + '/sendPhoto');
  await users.save('member', { pages: [] });
  await send();
  assert.equal((await request('/member')).eligible, false);
  await request('/member/test', 'POST', { confirmed: true }, 400);
  assert.equal(calls.length, 4);
  await users.remove('member');
  await users.save('member', { password: 'new-password', pages });
  assert.equal((await request('/member')).hasToken, false);
  assert.equal((await request('', 'DELETE')).hasToken, false);
  assert.equal((await db.query('SELECT * FROM account_telegram')).rowCount, 0);
});

test("Premium group membership requires an admin, matching destination and explicit confirmation",async t=>{
  const db=await testDb(t);
  const dir=await mkdtemp(join(tmpdir(),"group-test-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {AccountBots}=await import("../src/projects/tipico-phase-2/accountBots.js");
  const calls=[];
  let status="member";
  const bots=new AccountBots(db,"boss",join(dir,"key"),async(url,init)=>{
    assert.equal(init.redirect,"error");
    const method=url.split("/").pop();
    calls.push(method);
    assert.equal(init.body.get("user_id"),"123456");
    return {ok:true,json:async()=>({ok:true,result:method==="getChatMember"?{user:{id:123456},status}:true})};
  });
  const chat="-1000001234";
  await bots.save("~premium",{chat,token:"123:"+"a".repeat(30),events:["new"],minimum:4,margin:7,enabled:false});
  const args={chat,userId:"123456",action:"remove"};
  await assert.rejects(bots.groupMember(args),/Confirm/);
  await assert.rejects(bots.groupMember({...args,confirmed:true,chat:"-100888"}),/Save a Premium/);
  assert.equal(calls.length,0);
  status="administrator";
  await assert.rejects(bots.groupMember({...args,confirmed:true}),/non-administrator/);
  assert.deepEqual(calls,["getChatMember"]);
  status="member";
  assert.equal((await bots.groupMember({...args,confirmed:true})).status,"removed");
  assert.equal(calls.at(-1),"unbanChatMember");
  assert.equal((await bots.groupMember({...args,action:"approve",confirmed:true})).status,"approved");
  assert.equal((await bots.groupMember({...args,action:"decline",confirmed:true})).status,"declined");
});
