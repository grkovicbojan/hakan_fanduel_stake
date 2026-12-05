import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { apiRouter } from './api.js';
import { basicAuth, isLoopback, loginChecker, pageAccess } from './auth.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createMockRouter } from './mock.js';
import { Poller } from './poller.js';
import { Store } from './store.js';
import { ALL_PAGES, Users } from './users.js';

export async function createApp({ config, db, fetchImpl }) {
  const store = new Store(db);
  const poller = await new Poller({ store, config, fetchImpl }).init();
  const clock = { ntpSynchronized: 'unknown', checkedAt: null };
  const app = express();
  app.disable('x-powered-by');
  // nginx on the same machine sets X-Forwarded-For; trust only it, so req.ip is the real client.
  app.set('trust proxy', 'loopback');

  // The fake BetBurger API (mock mode only). Our own poller calls it.
  if (config.mock) app.use('/mock', createMockRouter({ errorRate: config.mockErrorRate }));

  const users = new Users(db);
  if (config.login) app.use(basicAuth(loginChecker(config.login, users)));
  // No login is only allowed on 127.0.0.1 (main() refuses otherwise): the local user is the admin.
  else app.use((req, res, next) => { req.user = { name: 'local', isAdmin: true, pages: ALL_PAGES }; next(); });
  app.use(pageAccess());
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
    next();
  });
  app.use('/fanduel-api', fanduelProxy(config.fanduelApiUrl));
  app.use('/api', apiRouter({ db, store, poller, config, clock, users }));

  // The old SportBet site (fanduel/). Its own server runs separately; this only serves its pages.
  if (config.fanduelDist && fs.existsSync(path.join(config.fanduelDist, 'index.html'))) {
    app.use('/fanduel', express.static(config.fanduelDist));
    app.use('/fanduel', (req, res, next) => (req.method === 'GET' ? res.sendFile(path.join(config.fanduelDist, 'index.html')) : next()));
  }

  if (fs.existsSync(path.join(config.frontendDist, 'index.html'))) {
    app.use(express.static(config.frontendDist));
    app.use((req, res, next) => (req.method === 'GET' && !req.path.startsWith('/api') ? res.sendFile(path.join(config.frontendDist, 'index.html')) : next()));
  } else {
    app.get('/', (req, res) => res.type('text').send('Frontend not built yet. Run: npm run build'));
  }

  app.use((err, req, res, next) => {
    store.log('error', `API error on ${req.method} ${req.path}: ${err.message}`);
    res.status(500).json({ error: 'Internal error' });
  });
  return { app, store, poller, clock };
}

// Passes a request on to the FanDuel project's server, without the login header.
function fanduelProxy(base) {
  return (req, res) => {
    const target = new URL(req.url, base);
    const headers = { ...req.headers, host: target.host, 'x-forwarded-for': req.ip ?? '' };
    delete headers.authorization;
    delete headers.cookie;
    const upstream = http.request(target, { method: req.method, headers }, up => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    upstream.on('error', () => {
      if (res.headersSent) res.end();
      else res.status(502).json({ error: 'The FanDuel server is not reachable.' });
    });
    req.pipe(upstream);
  };
}

// The test report needs to say whether the server clock was synchronised.
function checkClock(clock, store) {
  execFile('timedatectl', ['show', '-p', 'NTPSynchronized', '--value'], { timeout: 3000 }, (err, out) => {
    clock.ntpSynchronized = err ? 'unknown' : out.trim();
    clock.checkedAt = Date.now();
    store.log(clock.ntpSynchronized === 'yes' ? 'info' : 'warn', `Server clock NTP-synchronised: ${clock.ntpSynchronized}`);
  });
}

async function main() {
  const config = loadConfig();
  if (!isLoopback(config.host) && !config.login) {
    console.error(`Refusing to listen on ${config.host} without a login. Set ADMIN_USER and ADMIN_PASSWORD in .env, or use HOST=127.0.0.1.`);
    process.exit(1);
  }
  const db = await openDb(config.databaseUrl, config.dbSchema);
  const { app, store, poller, clock } = await createApp({ config, db });
  const server = app.listen(config.port, config.host, () => {
    if (config.mock) {
      const base = `http://127.0.0.1:${server.address().port}/mock`;
      config.prematchUrl = `${base}/pr`;
      config.liveUrl = `${base}/lv`;
    }
    const where = `http://${config.host}:${server.address().port}`;
    store.log('info', `Server started at ${where}${config.mock ? ' in MOCK MODE (generated data)' : ''}`);
    console.log(`BetBurger API test listening on ${where}${config.mock ? ' (MOCK MODE)' : ''}. Database schema: ${config.dbSchema}`);
    poller.start();
    checkClock(clock, store);
    setInterval(() => checkClock(clock, store), 6 * 3_600_000).unref();
  });

  const stop = async () => {
    await poller.shutdown();
    server.close();
    await db.end();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => {
    console.error(`Could not start: ${e.message}`);
    process.exit(1);
  });
}
