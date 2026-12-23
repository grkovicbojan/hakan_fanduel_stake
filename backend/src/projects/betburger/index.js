import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { betburgerRouter } from './router.js';
import { Poller } from './poller.js';
import { Store } from './store.js';

function checkClock(clock, store) {
  execFile('timedatectl', ['show', '-p', 'NTPSynchronized', '--value'], { timeout: 3000 }, (err, out) => {
    clock.ntpSynchronized = err ? 'unknown' : out.trim();
    clock.checkedAt = Date.now();
    store.log(clock.ntpSynchronized === 'yes' ? 'info' : 'warn', 'Server clock NTP-synchronised: ' + clock.ntpSynchronized);
  });
}

export function ensureBetBurgerSchema(db) {
  return db.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
}

export async function createBetBurger({ config, db, fetchImpl }) {
  await ensureBetBurgerSchema(db);
  const store = new Store(db);
  const poller = await new Poller({ store, config, fetchImpl }).init();
  const clock = { ntpSynchronized: 'unknown', checkedAt: null };
  const router = betburgerRouter({ db, store, poller, config, clock });
  let timer;
  return {
    store, poller, clock, router,
    start(port) {
      if (config.mock) {
        const base = 'http://127.0.0.1:' + port + '/mock';
        config.prematchUrl = base + '/pr';
        config.liveUrl = base + '/lv';
      }
      poller.start();
      checkClock(clock, store);
      timer = setInterval(() => checkClock(clock, store), 6 * 3600000);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      await poller.shutdown();
    }
  };
}
