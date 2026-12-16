// Tipico collector: in one pinned tab, opens Tipico's NBA list, then each game page, and sends what it finds
// to the server. A new round starts every few minutes (the server sets how many; 5 until it says).
import { API_BASE, COLLECTOR_KEY, CONTROL_KEY, LIST_URL } from "./config.js";
import { setupRemote } from "./remote.js";
import { englishLogLine } from "./diagnostics.mjs";

const ALARM = "tipico-round";
const LOAD_TIMEOUT_MS = 30_000;
const CONTENT_TIMEOUT_MS = 15_000;
const STUCK_ROUND_MS = 10 * 60_000;
const MAX_LOG = 40;
const DEFAULT_ROUND_MINUTES = 5;

const getState = async () => (await chrome.storage.local.get("state")).state ?? { running: false, log: [] };
async function setState(patch) {
  const state = { ...(await getState()), ...patch };
  await chrome.storage.local.set({ state });
  return state;
}
// Every round is a new set of page loads in the Tipico tab, so rounds are spaced out.
async function scheduleRounds(minutes, firstInMs = 500) {
  await chrome.alarms.create(ALARM, { periodInMinutes: minutes, when: Date.now() + firstInMs });
}
const roundMinutes = (state) => state.roundMinutes ?? DEFAULT_ROUND_MINUTES;

async function log(message) {
  const state = await getState();
  const line = `${new Date().toLocaleTimeString("en-US")}  ${message}`;
  await setState({ log: [line, ...(state.log ?? [])].slice(0, MAX_LOG) });
}

async function start(by) {
  if (!COLLECTOR_KEY) throw new Error("No collector key: download the extension again from the website's Extension page.");
  const state = await setState({ running: true, busySince: null });
  await scheduleRounds(roundMinutes(state));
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
  const state = await getState();
  if (state.running && !(await chrome.alarms.get(ALARM))) {
    await scheduleRounds(roundMinutes(state));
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
      summary: r ? `Last round ${new Date(r.endedAt).toISOString()}: ${roundSummary(r)}` : "No round yet",
      log: (state.log ?? []).slice(0, 15).map(englishLogLine)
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

function roundSummary(r) {
  const detail = r.noSection == null ? "" :
    ", " + r.noSection + " without player section, " + r.emptySection + " empty sections, " + r.unparsed + " unparsed pages";
  return r.pages + " of " + r.games + " games, " + r.prices + " prices, " + r.errors + " errors" + detail;
}

async function round() {
  const state = await getState();
  if (!state.running) return;
  if (state.busySince && Date.now() - state.busySince < STUCK_ROUND_MS) return; // the last round is still going
  await setState({ busySince: Date.now() });
  const summary = { startedAt: Date.now(), games: 0, pages: 0, prices: 0, errors: 0, noSection: 0, emptySection: 0, unparsed: 0 };
  try {
    const tabId = await ensureTab(state.tabId);
    const list = await visit(tabId, LIST_URL, "list");
    // The server also says which page sections hold the player bets and how often to come back, so these
    // can change without a new extension.
    const { games, playerSections, roundMinutes: minutes } = await send("list", LIST_URL, list.html);
    summary.games = games.length;
    const alarm = await chrome.alarms.get(ALARM);
    // No alarm means the collector was stopped meanwhile: leave it stopped.
    if (alarm && Number.isFinite(minutes) && minutes >= 1 && minutes <= 60 && alarm.periodInMinutes !== minutes) {
      await setState({ roundMinutes: minutes });
      await scheduleRounds(minutes, minutes * 60_000);
      await log(`Rounds now every ${minutes} min`);
    }
    const notes = new Set();
    for (const game of games) {
      if (!(await getState()).running) break;
      try {
        // Tipico sometimes reloads the page while it is being read ("Frame … was removed"): try once more.
        const page = await visit(tabId, game.url, "game", playerSections).catch((error) => {
          if (/did not load/.test(error.message)) throw error;
          return visit(tabId, game.url, "game", playerSections);
        });
        const answer = await send("game", game.url, page.html);
        summary.pages += 1;
        summary.prices += answer.rows ?? 0;
        if (page.note) notes.add(page.note);
        if (!page.html) summary.noSection++;
        else if (!page.html.includes('data-testid="odds-row"')) summary.emptySection++;
        else if (!answer.rows) {
          summary.unparsed++;
          notes.add(game.name + ": player odds rows found but no supported prices parsed");
        }
      } catch (error) {
        summary.errors += 1;
        await log(`${game.name}: ${error.message}`);
      }
    }
    for (const note of notes) await log(note);
    await log("Round done: " + roundSummary(summary));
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
// Returns { html, note }: the note says why a game page gave nothing.
async function visit(tabId, url, kind, playerSections) {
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
    args: [kind, CONTENT_TIMEOUT_MS, playerSections ?? "player"]
  });
  if (!result?.ok) throw new Error(result?.error ?? "could not read the page");
  return { html: result.html, note: result.note ?? null };
}

// Runs inside the Tipico page. Must not use anything from outside this function.
async function readPage(kind, timeoutMs, playerSections) {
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
  // Wait for the markets, then look for the player sections.
  while (Date.now() < until && !document.querySelector('[data-testid="odds-row"]')) await sleep(500);
  if (!document.querySelector('[data-testid="odds-row"]')) return { ok: false, error: "No markets loaded on the game page" };
  await sleep(1000);
  const HEADER = '[data-testid="market-grouping-category-header"]';
  const wanted = new RegExp(playerSections, "i");
  const title = (group) => group.querySelector(HEADER)?.textContent.replace(/\s+/g, " ").trim() ?? "";
  const groups = () =>
    [...document.querySelectorAll('[data-testid$="-collapsed"], [data-testid$="-expanded"]')].filter((g) => g.querySelector(HEADER));
  const players = () => groups().filter((g) => wanted.test(g.dataset.testid) || wanted.test(title(g)));

  // Sections further down may be drawn only once they are scrolled into view.
  for (let i = 0; i < 10 && !players().length; i += 1) {
    const before = groups();
    before.at(-1)?.scrollIntoView({ block: "end" });
    window.scrollTo(0, document.documentElement.scrollHeight);
    await sleep(500);
    // A stable first paint may still be waiting for the player section.
    if (i >= 3 && groups().length === before.length) break;
  }
  // Some pages keep the player bets on a tab of their own.
  if (!players().length) {
    const tab = [...document.querySelectorAll('[role="tab"], button')].find((el) => {
      const text = el.textContent.trim();
      return text.length < 40 && wanted.test(text);
    });
    if (tab) {
      tab.click();
      await sleep(2500);
    }
  }
  // Open the player sections that are closed.
  let opened = false;
  for (const group of players()) {
    if (group.querySelector('[data-testid="odds-row"]')) continue;
    group.querySelector(HEADER)?.click();
    opened = true;
  }
  if (opened) {
    const readyBy = Date.now() + 4000;
    await sleep(1500);
    while (Date.now() < readyBy && !players().some((g) => g.querySelector('[data-testid="odds-row"]'))) await sleep(500);
  }

  // Other market groups sometimes use a different heading. Look for the
  // player (team) format in their visible labels as well. The server still
  // validates each market and price before storing it.
  const candidates = groups().filter((group) => {
    if (wanted.test(group.dataset.testid) || wanted.test(title(group))) return true;
    if (!group.querySelector('[data-testid="odds-row"]')) return false;
    return [...group.querySelectorAll("span")].some((span) =>
      !span.childElementCount && /^[^()]{2,80} \([^()]{2,60}\) .{2,80}$/.test(span.textContent.trim())
    );
  });
  const found = candidates.filter((g, _, all) => !all.some((other) => other !== g && other.contains(g)));
  if (!found.length) {
    const sections = groups().length;
    const tabs = document.querySelectorAll('[role="tab"]').length;
    return {
      ok: true,
      html: "",
      note: "No player markets detected in " + sections + " market groups. Found " + tabs + " tabs."
    };
  }
  const html = found
    .map((group) => {
      const copy = group.cloneNode(true);
      copy.querySelectorAll("svg, img").forEach((el) => el.remove());
      copy.querySelectorAll("*").forEach((el) => {
        el.removeAttribute("class");
        el.removeAttribute("style");
      });
      return copy.outerHTML;
    })
    .join("");
  return { ok: true, html };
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
