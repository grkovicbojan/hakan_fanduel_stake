// One pinned tab, one active round. The control and collection alarms can
// each restore the other; neither requires a popup to remain open.
import { API_BASE, COLLECTOR_KEY, CONTROL_KEY, LIST_URL } from "./config.js";
import { setupRemote, postJson } from "./remote.js";
import { englishLogLine } from "./diagnostics.mjs";

const ALARM = "tipico-round";
const WATCH = "tipico-watch";
const LOAD_TIMEOUT_MS = 30_000;
const CONTENT_TIMEOUT_MS = 15_000;
const STUCK_ROUND_MS = 10 * 60_000;
const roundMinutes = (state) => state.roundMinutes ?? 5;
const HEARTBEAT_MS = 30_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const getState = async () => (await chrome.storage.local.get("state")).state ?? { running: false, log: [] };
let current = null;

// A heartbeat, a popup command and a round may all update state at once.
// Serialize short state transitions, never an entire page visit or HTTP call.
let pending = Promise.resolve();
function serial(fn) {
  const result = pending.then(fn);
  pending = result.catch(console.error);
  return result;
}

async function save(patch, message, incident = false) {
  const state = { ...(await getState()), ...patch };
  if (message) {
    const safe = message.replace(/https?:\/\/\S+/gi, "[address]").slice(0, 240);
    const line = new Date().toISOString() + "  " + safe;
    state.log = [line, ...(state.log ?? [])].slice(0, 40);
    if (incident) state.incidents = [line, ...(state.incidents ?? [])].slice(0, 10);
  }
  await chrome.storage.local.set({ state });
  return state;
}

function log(message, incident = false) {
  return serial(() => save({}, message, incident));
}

function scheduleRounds(minutes, delay = 500) {
  return chrome.alarms.create(ALARM, { periodInMinutes: minutes, when: Date.now() + delay });
}

function start(by) {
  return serial(async () => {
    if (!COLLECTOR_KEY) throw new Error("Missing collector key. Download the extension again.");
    current?.abort();
    current = null;
    const state = await save({ running: true, busySince: null, startedAt: Date.now(), stage: null }, "Started" + by);
    await scheduleRounds(roundMinutes(state));
  });
}

function stop(by) {
  return serial(async () => {
    current?.abort();
    current = null;
    await save({ running: false, busySince: null, stage: null }, "Stopped" + by);
    await chrome.alarms.clear(ALARM);
  });
}

const control = setupRemote({
  kind: "tipico",
  apiBase: API_BASE,
  key: CONTROL_KEY,
  status: async () => {
    const state = await getState();
    const r = state.lastRound;
    const last = r ? `Last round ${new Date(r.endedAt).toISOString()}: ${roundSummary(r)}` : "No round yet";
    // Keep recent failures visible on the server even after many successful rounds.
    const lines = [...new Set([...(state.log ?? []).slice(0, 10), ...(state.incidents ?? [])])];
    return {
      running: Boolean(state.running),
      url: LIST_URL,
      summary: state.stage ? last + " · Now: " + state.stage : last,
      log: lines.map(englishLogLine)
    };
  },
  apply: (command) => command.action === "start" ? start(" by the admin") : stop(" by the admin"),
  onConnection: async (online, detail) => {
    await log((online ? "Connection restored: " : "Heartbeat failed: ") + detail, true);
    if (online) await checkRound("reconnect");
  }
});

// Session storage prevents a stale tab ID from claiming an unrelated tab after
// a browser restart. Never close or navigate a tab the user has repurposed.
async function ownedTab() {
  const { collectorTab } = await chrome.storage.session.get("collectorTab");
  if (!collectorTab) return null;
  const tab = await boundedTabCall(chrome.tabs.get(collectorTab)).catch(() => null);
  if (!tab?.pinned) return null;
  const url = tab.pendingUrl || tab.url;
  if (url !== "about:blank" && url !== LIST_URL && !url?.startsWith(LIST_URL + "/event/")) return null;
  return tab;
}

// Cleanup must not block the watchdog behind a hung tab API.
async function boundedTabCall(request) {
  let timer;
  try {
    return await Promise.race([
      request,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Tab API timeout")), 5000); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function replaceTab() {
  const tab = await ownedTab();
  await chrome.storage.session.remove("collectorTab");
  if (tab && !tab.active) await boundedTabCall(chrome.tabs.remove(tab.id)).catch(() => {});
}

async function ensureTab(signal) {
  const saved = await ownedTab();
  signal.throwIfAborted();
  if (saved) return saved.id;
  const tab = await chrome.tabs.create({ url: "about:blank", active: false, pinned: true });
  if (signal.aborted) {
    // The tab was created for a round which stopped while creation was pending.
    if (!tab.active && tab.pinned && (tab.pendingUrl || tab.url) === "about:blank") {
      await boundedTabCall(chrome.tabs.remove(tab.id)).catch(() => {});
    }
    signal.throwIfAborted();
  }
  await chrome.storage.session.set({ collectorTab: tab.id });
  return tab.id;
}

async function ensureWatch() {
  if (!(await chrome.alarms.get(WATCH))) {
    await chrome.alarms.create(WATCH, { periodInMinutes: 0.5 });
  }
}

function checkRound(trigger) {
  return serial(async () => {
    const state = await getState();
    if (!state.running) return;
    const now = Date.now();
    const minutes = roundMinutes(state);
    const alarm = await chrome.alarms.get(ALARM);
    if (!alarm || alarm.periodInMinutes !== minutes) {
      await scheduleRounds(minutes, minutes * 60_000);
      await save({}, "Missing collection alarm restored", true);
    }
    const interrupted = state.busySince && !current;
    const stuck = current && now - state.busySince >= STUCK_ROUND_MS;
    if (current && !stuck) return;
    const lastActivity = Math.max(state.startedAt || 0, state.lastRound?.endedAt || 0);
    const stale = now - lastActivity >= Math.max(STUCK_ROUND_MS, minutes * 60_000);
    const lastSuccess = Math.max(state.startedAt || 0, state.lastSuccessAt || 0);
    const failedTooLong = state.lastRound?.errors && now - lastSuccess >= STUCK_ROUND_MS &&
      now - (state.lastRecoveryAt || 0) >= STUCK_ROUND_MS;
    if (trigger === "watch" && alarm && !interrupted && !stuck && !stale && !failedTooLong) return;
    if (trigger === "reconnect" && !interrupted && !stuck && now - lastActivity < HEARTBEAT_MS && !state.lastRound?.errors) return;
    if (interrupted || stuck || stale || failedTooLong || trigger === "reconnect") {
      current?.abort();
      current = null;
      const cause = stuck ? "Round timed out" : interrupted ? "Worker interrupted" :
        trigger === "reconnect" ? "Reconnected" : failedTooLong ? "No successful round for 10 min" : "Round overdue";
      await save({ lastRecoveryAt: now }, `${cause}; retrying from list${state.stage ? " (was " + state.stage + ")" : ""}`, true);
      if (stuck || interrupted || failedTooLong) await replaceTab();
    }
    const job = new AbortController();
    await save({ busySince: now, stage: "Opening NBA list" });
    current = job;
    void round(job, now).catch(console.error);
  });
}

function monitor() {
  void ensureWatch().catch(console.error);
  void control.ensureAlarm().catch(console.error);
  void checkRound("watch").catch(console.error);
}

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === ALARM) {
    void ensureWatch().catch(console.error);
    void control.ensureAlarm().catch(console.error);
    void checkRound("alarm").catch(console.error);
  } else if (name === WATCH) {
    monitor();
  } else if (name === "remote-heartbeat") {
    void ensureWatch().catch(console.error);
  }
});
chrome.runtime.onStartup.addListener(monitor);
chrome.runtime.onInstalled.addListener(monitor);
self.addEventListener("online", () => { void control.run().catch(console.error); });
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  (async () => {
    try {
      if (message?.type === "start") await start("");
      else if (message?.type === "stop") await stop("");
    } catch (error) {
      await log(error.message, true);
    }
    reply({ ...(await getState()), remote: (await chrome.storage.local.get("remote")).remote ?? null });
  })().catch(console.error);
  return true;
});
monitor();

function roundSummary(r) {
  const detail = r.noSection == null ? "" :
    ", " + r.noSection + " without player section, " + r.emptySection + " empty sections, " + r.unparsed + " unparsed pages";
  return r.pages + " of " + r.games + " games, " + r.prices + " prices, " + r.errors + " errors" + detail;
}

async function round(job, startedAt) {
  const { signal } = job;
  let lastPriceAt;
  const summary = { startedAt, games: 0, pages: 0, prices: 0, errors: 0, noSection: 0, emptySection: 0, unparsed: 0 };
  const update = (patch, message, incident) => serial(() => {
    signal.throwIfAborted();
    return save(patch, message, incident);
  });
  try {
    const list = await readWithRecovery(signal, LIST_URL, "list");
    await update({ stage: "Uploading NBA list" });
    const { games, playerSections, roundMinutes: minutes } = await send("list", LIST_URL, list.html, signal);
    if (!Array.isArray(games)) throw new Error("Invalid game list response");
    summary.games = games.length;
    await serial(async () => {
      signal.throwIfAborted();
      if (Number.isFinite(minutes) && minutes >= 1 && minutes <= 60 && minutes !== roundMinutes(await getState())) {
        await scheduleRounds(minutes, minutes * 60_000);
        await save({ roundMinutes: minutes }, `Rounds now every ${minutes} min`);
      }
    });
    for (const [index, game] of games.entries()) {
      const label = `${index + 1}/${games.length} ${game.name}`;
      try {
        await update({ stage: "Reading " + label });
        const page = await readWithRecovery(signal, game.url, "game", playerSections);
        await update({ stage: "Uploading " + label });
        const answer = await send("game", game.url, page.html, signal);
        if (!Number.isInteger(answer.rows)) throw new Error("Invalid price response");
        summary.pages++;
        summary.prices += answer.rows;
        if (answer.rows) lastPriceAt = Date.now();
        if (!page.html) summary.noSection++;
        else if (!page.html.includes('data-testid="odds-row"')) summary.emptySection++;
        else if (!answer.rows) summary.unparsed++;
        if (!answer.rows) await update({}, label + ": " + (page.note ?? "No supported prices parsed"));
      } catch (error) {
        signal.throwIfAborted();
        summary.errors++;
        await update({}, label + ": " + error.message, true);
        if (error.status === 401 || error.status === 403 || error.status === 429 || error.noService) break;
      }
    }
  } catch (error) {
    if (signal.aborted) return;
    summary.errors++;
    await update({}, "Round failed: " + error.message, true);
  } finally {
    await serial(async () => {
      if (current !== job) return;
      current = null;
      const endedAt = Date.now();
      const patch = { busySince: null, stage: null, lastRound: { ...summary, endedAt } };
      if (!summary.errors) patch.lastSuccessAt = endedAt;
      if (lastPriceAt) patch.lastPriceAt = lastPriceAt;
      await save(patch, "Round done: " + roundSummary(summary));
    });
  }
}

function send(kind, url, html, signal) {
  return postJson(API_BASE + "/lines/collect", { "x-collector-key": COLLECTOR_KEY }, { kind, url, html }, signal);
}

// Bound the entire visit, including a hung tabs.update or executeScript promise.
async function readWithRecovery(signal, url, kind, playerSections) {
  if (url !== LIST_URL && !url.startsWith(LIST_URL + "/event/")) throw new Error("Unexpected game address");
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const visitController = new AbortController();
    const abort = () => visitController.abort();
    signal.addEventListener("abort", abort, { once: true });
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          abort();
          reject(new Error("Tab did not respond within 60 s"));
        }, 60_000);
      });
      const read = async () => {
        const tabId = await ensureTab(visitController.signal);
        visitController.signal.throwIfAborted();
        return visit(visitController.signal, tabId, url, kind, playerSections);
      };
      return await Promise.race([read(), deadline]);
    } catch (error) {
      signal.throwIfAborted();
      if (attempt || error.noService) throw error;
      await log(`Retrying ${kind} in a new collector tab: ${error.message}`, true);
      signal.throwIfAborted();
      await replaceTab();
    } finally {
      signal.removeEventListener("abort", abort);
      clearTimeout(timer);
    }
  }
}

// Opens the address and waits until the tab shows it and its HTML is parsed. Chrome's "complete" signal is
// not used: pages full of trackers and outside images can take very long to reach it.
// Returns { html, note }: the note says why a game page gave nothing.
async function visit(signal, tabId, url, kind, playerSections) {
  const expected = new URL(url).pathname;
  await chrome.tabs.update(tabId, { url });
  const until = Date.now() + LOAD_TIMEOUT_MS;
  for (;;) {
    await sleep(500);
    signal.throwIfAborted();
    try {
      const [{ result: ready }] = await chrome.scripting.executeScript({
        target: { tabId },
        func: (path) => location.pathname.replace(/\/$/, "") === path && document.readyState !== "loading",
        args: [expected]
      });
      if (ready) break;
    } catch {
      // the page is still changing
    }
    if (Date.now() > until) throw new Error("the page did not load within 30 s");
  }
  signal.throwIfAborted();
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: readPage,
    args: [kind, CONTENT_TIMEOUT_MS, playerSections ?? "player", expected]
  });
  signal.throwIfAborted();
  if (!result?.ok) throw Object.assign(new Error(result?.error ?? "Could not read the page"), { noService: result?.noService });
  return { html: result.html, note: result.note ?? null };
}

// Runs inside the Tipico page. Must not use anything from outside this function.
async function readPage(kind, timeoutMs, playerSections, expected) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = Date.now() + timeoutMs;
  const isExpected = () => location.pathname.replace(/\/$/, "") === expected;
  if (!isExpected()) return { ok: false, error: "The tab changed during navigation" };
  if (/no service/i.test(document.title)) {
    return { ok: false, noService: true, error: "Tipico shows 'No Service': this computer must be in Germany or Austria." };
  }
  if (kind === "list") {
    // The game list is in the page's JSON-LD (names, start times, addresses).
    const ldJson = () => [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.outerHTML).join("");
    while (Date.now() < until && !ldJson().includes("SportsEvent")) await sleep(500);
    if (!isExpected()) return { ok: false, error: "List tab changed" };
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

  // An ordinary market can mount well before player prices. A stable group
  // count is not a completion signal. Give late sections their own window.
  const readyBy = Date.now() + 8000;
  let triedTab = false;
  const opened = new Set();
  while (Date.now() < readyBy) {
    if (!isExpected()) return { ok: false, error: "Game tab changed" };
    const sections = players();
    if (sections.length && sections.every((g) => g.querySelector('[data-testid="odds-row"]'))) break;
    for (const group of sections) {
      if (group.querySelector('[data-testid="odds-row"]') || !group.dataset.testid.endsWith("-collapsed")) continue;
      if (!opened.has(group.dataset.testid)) {
        opened.add(group.dataset.testid);
        group.querySelector(HEADER)?.click();
      }
    }
    if (!sections.length) {
      groups().at(-1)?.scrollIntoView({ block: "end" });
      window.scrollTo(0, document.documentElement.scrollHeight);
      if (!triedTab && readyBy - Date.now() < 6000) {
        const tab = [...document.querySelectorAll('[role="tab"], button')].find((el) => {
          const text = el.textContent.trim();
          return text.length < 40 && wanted.test(text);
        });
        if (tab) {
          triedTab = true;
          tab.click();
        }
      }
    }
    await sleep(500);
  }
  if (!isExpected()) return { ok: false, error: "Game tab changed" };

  // Other market groups sometimes use a different heading. Look for the
  // player (team) format in their visible labels as well. The server still
  // validates each market and price before storing it.
  const candidates = groups().filter((group) => {
    if (wanted.test(group.dataset.testid) || wanted.test(title(group))) return true;
    if (!group.querySelector('[data-testid="odds-row"]')) return false;
    return [...group.querySelectorAll("span")].some((span) =>
      !span.childElementCount && /^[^()]{2,80} \((?![\d.,]+\))[^()]{2,60}\) .{2,80}$/.test(span.textContent.trim())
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
  return { ok: true, html, note: html.includes('data-testid="odds-row"') ? null : "Player section has no odds rows" };
}
