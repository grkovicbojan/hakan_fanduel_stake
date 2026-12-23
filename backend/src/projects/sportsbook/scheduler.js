import { isStakeHostUrl } from "./lib/stakeHosts.js";
import { getPendingMatchIds, getUniqueMatchUrlsForWebsite } from './db/matchRepo.js';
import { getMatchWebsiteInfosByWebsite } from './db/matchWebsiteRepo.js';
import { listApiWebsites, findWebsiteByUrlAny, ScrapeTypes } from '../../common/db/websiteRepo.js';
import { insertAlert } from '../../common/db/alertsRepo.js';
import { WorkerPool } from './orchestrator/workerPool.js';
import { TaskTypes } from './orchestrator/taskQueue.js';

export async function startScheduler(queue, workerCount) {
  const workers = new WorkerPool({ workerCount, queue });
  await workers.start();
  const schedule = task => setInterval(async () => {
    try {
      await task();
      workers.runLoop();
    } catch (error) {
      await insertAlert({ type: 'scheduler_error', message: error.message });
    }
  }, 10000);
  const pending = schedule(async () => {
    for (const id of await getPendingMatchIds(1000)) {
      queue.push({ type: TaskTypes.COMPARE_MATCH_DETAIL, note: id });
    }
  });
  const scrape = schedule(async () => {
    for (const website of await listApiWebsites()) {
      if (website.last_scraped_at && Date.now() - website.last_scraped_at < website.scrape_interval * 1000) continue;
      queue.push({ type: TaskTypes.EXTRACT_MAIN_WEBSITE, note: website.url });
      for (const match of await getMatchWebsiteInfosByWebsite(website.url)) {
        queue.push({ type: TaskTypes.EXTRACT_SUB_WEBSITE, note: match.url });
      }
    }
  });
  return async () => {
    clearInterval(pending);
    clearInterval(scrape);
    await workers.stop();
  };
}

// Only Sportsbook knows which jobs to schedule and which sites use the server
// API instead of a browser. The collector shares the same snapshot with Tipico.
export function sportsbookIngest(queue) {
  return async (type, url) => {
    if (type === 'S') {
      queue.push({ type: TaskTypes.EXTRACT_SUB_WEBSITE, note: url });
      return;
    }
    if (type === 'M') queue.push({ type: TaskTypes.EXTRACT_MAIN_WEBSITE, note: url });
    const urls = [];
    for (const match of await getUniqueMatchUrlsForWebsite(url)) {
      if (isStakeHostUrl(match)) {
        const site = await findWebsiteByUrlAny(match);
        if (site && Number(site.scrape_type) === ScrapeTypes.API) continue;
      }
      urls.push(match);
    }
    return urls;
  };
}
