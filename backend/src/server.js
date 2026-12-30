// One process, two network boundaries: authenticated website and extension intake.
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import express from 'express';
import compression from 'compression';
import path from 'node:path';
import { mountSessions } from './common/sessions.js';
import { isLoopback, pageAccess } from './common/auth.js';
import { ProjectAlerts } from './common/projectAlerts.js';
import { accountRouter } from './common/accounts.js';
import { loadConfig } from './common/config/portal.js';
import { env } from './common/config/env.js';
import { openDb } from './common/db/portal.js';
import { pool } from './common/db/pool.js';
import { logger } from './common/lib/logger.js';
import { startGameClock } from "./common/lines/gameClock.js";
import { ensureLineSchema } from './common/lines/store.js';
import { createCollectorApp } from './common/collectors/app.js';
import { createExtensionRouter, ensureExtensionSchema } from './common/extensions/router.js';
import { collectorWatch } from './common/extensions/tipicoWatch.js';
import { mountSite } from './common/site.js';
import { ALL_PAGES, Users } from './common/users.js';
import { createBetBurger } from './projects/betburger/index.js';
import { createMockRouter } from './projects/betburger/mock.js';
import { sportsbookRouter } from './projects/sportsbook/router.js';
import { startScheduler, sportsbookIngest } from './projects/sportsbook/scheduler.js';
import { TaskQueue } from './projects/sportsbook/orchestrator/taskQueue.js';
import { createLinesRouter } from './projects/tipico-phase-1/router.js';
import { phase2Router } from './projects/tipico-phase-2/router.js';
import { performanceRouter } from './projects/performance/router.js';
import { startStudy } from './projects/performance/worker.js';
import { Monitor } from './projects/tipico-phase-2/monitor.js';
import { clearPrivateState } from './projects/tipico-phase-2/personal.js';
import { AccountBots } from './projects/tipico-phase-2/accountBots.js';
import { dispatch } from './projects/tipico-phase-2/notify.js';

export async function createApp({ config, db, fetchImpl, telegramFetch, monitor, queue = new TaskQueue() }) {
  const users = new Users(db, clearPrivateState);
  const admin = config.login ? config.login.user || 'admin' : 'local';
  const pushAccess = async accounts => {
    const permitted = new Set(await users.pushRecipients(accounts));
    if (accounts.includes(admin)) permitted.add(admin);
    return permitted;
  };
  const pushDevices = async devices => {
    const accounts = await pushAccess([...new Set(devices.map(d => d.account))]);
    const active = config.login ? (await db.query(
      'SELECT id,account FROM portal_sessions WHERE id=ANY($1::uuid[]) AND expires_at>now()',
      [devices.map(d => d.session_id).filter(Boolean)])).rows : [];
    const sessions = new Map(active.map(s => [s.id, s.account]));
    return new Set(devices.filter(d => accounts.has(d.account) &&
      (!config.login || sessions.get(d.session_id) === d.account)).map(d => d.endpoint));
  };
  const bots = new AccountBots(db, admin, config.telegramKeyFile, telegramFetch);
  const phase2 = monitor ?? new Monitor(
    (event, keys) => dispatch(event, keys, undefined, pushDevices, bots),
    (changes, expired) => bots.broadcastValues(changes, expired)
  );
  const watch = collectorWatch(() => ({ admin, keys:phase2.keys, pushDevices, history:bots.history }));
  const betburger = await createBetBurger({ config, db, fetchImpl });
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  if (config.mock) app.use('/mock', createMockRouter({ errorRate: config.mockErrorRate }));
  // Never buffer server-sent events, media, or private extension downloads.
  app.use(compression({
    level: 4,
    filter: (req, res) => req.method === 'GET' && !req.path.endsWith('/events') &&
      /^(application\/json|text\/(javascript|css)|application\/javascript)\b/i.test(res.getHeader('Content-Type') || '') &&
      compression.filter(req, res)
  }));
  app.use('/assets', express.static(path.join(config.frontendDist, 'assets'), {
    setHeaders(res, file) {
      if (/-[a-zA-Z0-9_-]{8,}\.(js|css)$/.test(file)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
  }));
  if (config.login) mountSessions(app, config, users);
  else app.use((req, res, next) => {
    req.user = { name: 'local', isAdmin: true, pages: ALL_PAGES };
    next();
  });
  app.use(pageAccess());
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
    next();
  });

  app.use('/api/performance',express.json({limit:'64kb'}),performanceRouter());
  app.use('/api', express.json({ limit: '100kb' }), accountRouter({ users, config, bots, collectorNotice:watch.notice }), betburger.router);
  app.use('/fanduel-api', express.json({ limit: '2mb' }));
  app.use('/fanduel-api/ext', createExtensionRouter());
  app.use('/fanduel-api/lines/phase-2', phase2Router(phase2, users, bots));
  app.use('/fanduel-api/lines', createLinesRouter());
  app.use('/fanduel-api', sportsbookRouter());
  mountSite(app, config);

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    logger.error('Request failed', { method: req.method, path: req.path, error: err.type === 'entity.parse.failed' ? 'Invalid JSON' : err.message });
    res.status(err.status ?? 500).json({ error: 'Request failed' });
  });
  return { app, watch, alerts:new ProjectAlerts(bots), collectors: createCollectorApp(sportsbookIngest(queue)), queue, phase2, pushAccess, pushDevices, betburger,
    store: betburger.store, poller: betburger.poller, clock: betburger.clock };
}

export async function startServer(config = loadConfig()) {
  if (!isLoopback(config.host) && !config.login) throw Error('Set ADMIN_USER and ADMIN_PASSWORD before listening publicly.');
  const db = await openDb(config.databaseUrl, config.dbSchema);
  const { app, collectors, queue, phase2, betburger, alerts, watch } = await createApp({ config, db });
  const intake = collectors.listen(env.backendPort, env.backendHost);
  await once(intake, 'listening');
  const portal = app.listen(config.port, config.host);
  await once(portal, 'listening');
  betburger.start(portal.address().port);
  alerts.start();
  console.log(`Odds Monitor: website on ${config.host}:${portal.address().port}, collectors on ${env.backendHost}:${intake.address().port}`);

  // A temporary failure in one data source must not stop the other projects.
  let stopping = false;
  const retries = new Set();
  const run = (name, task) => {
    if (stopping) return;
    task().catch(error => {
      logger.error(name + ' unavailable; retrying', { error: error.message });
      if (stopping) return;
      const timer = setTimeout(() => { retries.delete(timer); run(name, task); }, 30000);
      retries.add(timer);
    });
  };
  run('Shared line tables', ensureLineSchema);
  run('Extension status', async () => {
    await ensureExtensionSchema();
    if (!stopping && !config.mock) watch.start();
  });
  run('Phase 2 monitor', () => phase2.start());
  let stopStudy;
  run('Performance Tracker',async()=>{
    const end=await startStudy(phase2,!config.mock && process.env.NBA_SCOREBOARD!=='0');
    if(stopping) await end(); else stopStudy=end;
  });
  const stopClock = !config.mock && process.env.NBA_SCOREBOARD !== '0' ? startGameClock(phase2) : null;
  const stopWorkers = await startScheduler(queue, Math.max(1, env.cthreadCount));
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    for (const timer of retries) clearTimeout(timer);
    for (const server of [portal, intake]) {
      server.close();
      server.closeAllConnections();
    }
    await stopClock?.();
    await stopStudy?.();
    await Promise.all([watch.stop(), alerts.stop(), phase2.stop(), stopWorkers(), betburger.stop()]);
    await Promise.all([pool.end(), db.end()]);
  };
  return { portal, intake, stop };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer().then(({ stop }) => {
    const shutdown = () => stop().then(() => process.exit(0), error => {
      console.error('Shutdown failed:', error.message);
      process.exit(1);
    });
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  }).catch(error => {
    console.error('Could not start Odds Monitor:', error.message);
    process.exit(1);
  });
}
