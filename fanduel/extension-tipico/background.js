// Tipico collector: in one pinned tab, opens Tipico's NBA list, then each game page, and sends what it finds
// to the server. A new round starts every minute (if the last one is finished).
import { API_BASE, COLLECTOR_KEY, CONTROL_KEY, LIST_URL } from "./config.js";
import { setupRemote } from "./remote.js";

const ALARM = "tipico-round";
const LOAD_TIMEOUT_MS = 30_000;
const CONTENT_TIMEOUT_MS = 15_000;
const STUCK_ROUND_MS = 10 * 60_000;
const MAX_LOG = 40;

const getState = async () => (await chrome.storage.local.get("state")).state ?? { running: false, log: [] };
async function setState(patch) {
  const state = { ...(await getState()), ...patch };
  await chrome.storage.local.set({ state });
  return state;
}
async function log(message) {
  const state = await getState();
  const line = `${new Date().toLocaleTimeString()}  ${message}`;
  await setState({ log: [line, ...(state.log ?? [])].slice(0, MAX_LOG) });
}

async function start(by) {
  if (!COLLECTOR_KEY) throw new Error("No collector key: download the extension again from the website's Extension page.");
  await setState({ running: true, busySince: null });
  await chrome.alarms.create(ALARM, { periodInMinutes: 1, when: Date.now() + 500 });
  await log(`Started${by}`);
}
async function stop(by) {
  await setState({ running: false, busySince: null });
  await chrome.alarms.clear(ALARM);
  await log(`Stopped${by}`);
}

// Chrome may drop alarms when it restarts or the extension is reloaded, while "running" stays saved.
// This runs on every service-worker start (the remote-control alarm wakes it every 30 s).
async function keepAlarm() {
  if ((await getState()).running && !(await chrome.alarms.get(ALARM))) {
    await chrome.alarms.create(ALARM, { periodInMinutes: 1, when: Date.now() + 500 });
    await log("Started again (Chrome restarted or the extension was reloaded)");
  }
}
void keepAlarm();
chrome.runtime.onStartup.addListener(() => {
  // Tab ids from the last Chrome session are not valid any more (one could now be another tab).
  void setState({ tabId: null, busySince: null });
});

// The admin can start and stop the collector from the website's Extension page.
setupRemote({
  kind: "tipico",
  apiBase: API_BASE,
  key: CONTROL_KEY,
  status: async () => {
    const state = await getState();
    const r = state.lastRound;
    return {
      running: Boolean(state.running),
      url: LIST_URL,
      summary: r ? `Last round ${new Date(r.endedAt).toISOString()}: ${r.pages} of ${r.games} games, ${r.prices} prices, ${r.errors} errors` : "No round yet",
      log: (state.log ?? []).slice(0, 15)
    };
  },
  apply: (command) => (command.action === "start" ? start(" by the admin") : stop(" by the admin"))
});

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  (async () => {
    try {
      if (message?.type === "start") await start("");
      else if (message?.type === "stop") await stop("");
    } catch (error) {
      await log(error.message);
    }
    reply({ ...(await getState()), remote: (await chrome.storage.local.get("remote")).remote ?? null });
  })();
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void round();
});

async function round() {
  const state = await getState();
  if (!state.running) return;
  if (state.busySince && Date.now() - state.busySince < STUCK_ROUND_MS) return; // the last round is still going
  await setState({ busySince: Date.now() });
  const summary = { startedAt: Date.now(), games: 0, pages: 0, prices: 0, errors: 0 };
  try {
    const tabId = await ensureTab(state.tabId);
    const list = await visit(tabId, LIST_URL, "list");
    const { games } = await send("list", LIST_URL, list);
    summary.games = games.length;
    for (const game of games) {
      if (!(await getState()).running) break;
      try {
        const html = await visit(tabId, game.url, "game");
        const answer = await send("game", game.url, html);
        summary.pages += 1;
        summary.prices += answer.rows ?? 0;
      } catch (error) {
        summary.errors += 1;
        await log(`${game.name}: ${error.message}`);
      }
    }
    await log(`Round done: ${summary.pages} of ${summary.games} games, ${summary.prices} prices`);
  } catch (error) {
    summary.errors += 1;
    await log(`Round failed: ${error.message}`);
  } finally {
    await setState({ busySince: null, lastRound: { ...summary, endedAt: Date.now() } });
  }
}

async function ensureTab(tabId) {
  if (tabId) {
    try {
      return (await chrome.tabs.get(tabId)).id;
    } catch {
      // closed by the user: open a new one
    }
  }
  const tab = await chrome.tabs.create({ url: "about:blank", active: false, pinned: true });
  await setState({ tabId: tab.id });
  return tab.id;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Opens the address and waits until the tab shows it and its HTML is parsed. Chrome's "complete" signal is
// not used: pages full of trackers and outside images can take very long to reach it.
async function visit(tabId, url, kind) {
  const expected = url.match(/\/event\/\d+/)?.[0] ?? new URL(url).pathname;
  await chrome.tabs.update(tabId, { url });
  const until = Date.now() + LOAD_TIMEOUT_MS;
  for (;;) {
    await sleep(500);
    try {
      const [{ result: ready }] = await chrome.scripting.executeScript({
        target: { tabId },
        func: (part) => location.href.includes(part) && document.readyState !== "loading",
        args: [expected]
      });
      if (ready) break;
    } catch {
      // the page is still changing
    }
    if (Date.now() > until) throw new Error("the page did not load within 30 s");
  }
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: readPage,
    args: [kind, CONTENT_TIMEOUT_MS]
  });
  if (!result?.ok) throw new Error(result?.error ?? "could not read the page");
  return result.html;
}

// Runs inside the Tipico page. Must not use anything from outside this function.
async function readPage(kind, timeoutMs) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = Date.now() + timeoutMs;
  if (/no service/i.test(document.title)) {
    return { ok: false, error: "Tipico shows 'No Service': this computer must be in Germany or Austria." };
  }
  if (kind === "list") {
    // The game list is in the page's JSON-LD (names, start times, addresses).
    const ldJson = () => [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.outerHTML).join("");
    while (Date.now() < until && !ldJson().includes("SportsEvent")) await sleep(500);
    const html = ldJson();
    return html.includes("SportsEvent") ? { ok: true, html } : { ok: false, error: "no game list on the NBA page" };
  }
  // Game page: wait for the markets, then take only the "Spieler" (players) section.
  while (Date.now() < until && !document.querySelector('[data-testid="odds-row"]')) await sleep(500);
  await sleep(1000);
  const section = () => document.querySelector('[data-testid^="spieler-"]');
  let players = section();
  if (players && !players.querySelector('[data-testid="odds-row"]')) {
    players.querySelector('[data-testid="market-grouping-category-header"]')?.click();
    await sleep(1500);
    players = section();
  }
  if (!players) return { ok: true, html: "" }; // no player bets for this game yet
  const copy = players.cloneNode(true);
  copy.querySelectorAll("svg, img").forEach((el) => el.remove());
  copy.querySelectorAll("*").forEach((el) => {
    el.removeAttribute("class");
    el.removeAttribute("style");
  });
  return { ok: true, html: copy.outerHTML };
}

async function send(kind, url, html) {
  const response = await fetch(`${API_BASE}/lines/collect`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-collector-key": COLLECTOR_KEY },
    body: JSON.stringify({ kind, url, html })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message ?? `the server answered ${response.status}`);
  return data;
}
