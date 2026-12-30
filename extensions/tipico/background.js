// One pinned tab, one active round. The control and collection alarms can
// each restore the other; neither requires a popup to remain open.
import { API_BASE, COLLECTOR_KEY, CONTROL_KEY, LIST_URL } from "./config.js";
import { setupRemote, postJson } from "./remote.js";
import { englishLogLine } from "./diagnostics.mjs";

const ALARM = "tipico-round";
const WATCH = "tipico-watch";
const LOAD_TIMEOUT_MS = 30_000;
const CONTENT_TIMEOUT_MS = 25_000;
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
    const lines = [...new Set([...(state.incidents ?? []).slice(0, 3), ...(state.log ?? []).slice(0, 20)])];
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
    ", " + r.noSection + " without player section, " + r.emptySection + " empty sections, " + r.unparsed + " unparsed pages, " + (r.held ?? 0) + " held snapshots";
  return r.pages + " of " + r.games + " games, " + r.prices + " prices, " + r.errors + " errors" + detail +
    (r.listSource ? " · NBA list: " + r.listSource + (r.cached ? " · " + r.cached + (r.cached === 1 ? " saved game" : " saved games") : "") : "");
}

async function round(job, startedAt) {
  const { signal } = job;
  let lastPriceAt;
  const summary = { startedAt, games: 0, pages: 0, prices: 0, errors: 0, noSection: 0, emptySection: 0, unparsed: 0, held: 0 };
  const update = (patch, message, incident) => serial(() => {
    signal.throwIfAborted();
    return save(patch, message, incident);
  });
  try {
    let list;
    try {
      list = await readWithRecovery(signal, LIST_URL, "list");
    } catch (error) {
      signal.throwIfAborted();
      if (error.noService) throw error;
      await update({}, "NBA list unavailable: " + error.message, true);
      // Ask for known fixtures only after both page visits fail. Never retry
      // a refused upload or an explicit service restriction via this path.
      list = { html: "", scan: { mode: "nba-list", events: [] } };
    }
    await update({ stage: "Checking NBA schedule" });
    const { games, playerSections, controls, roundMinutes: minutes, schedule } =
      await send("list", LIST_URL, list.html, signal, list.scan);
    if (schedule) {
      summary.listSource = schedule.source;
      summary.cached = schedule.cached;
      const info = `NBA list: ${schedule.source} · ${schedule.structured} structured, ${schedule.rendered} rendered, ${schedule.cached} saved, ${schedule.unparsed} unreadable`;
      if (schedule.source !== "JSON-LD" || schedule.unparsed) {
        await update({}, info + (list.note ? " · " + list.note : ""), true);
      }
      if (schedule.source === "Unavailable") throw new Error("No readable NBA list or eligible saved games");
    }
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
        const page = await readWithRecovery(signal, game.url, "game", playerSections, controls);
        await update({ stage: "Uploading " + label });
        const answer = await send("game", game.url, page.html, signal, page.scan);
        if (!Number.isInteger(answer.rows)) throw new Error("Invalid price response");
        summary.pages++;
        summary.prices += answer.rows;
        if (page.scan) {
          const stats = page.scan;
          const note = "point players " + stats.initial + " → " + stats.final +
            ", accepted " + (answer.skipped ? 0 : answer.players ?? stats.final) +
            ", headers " + (stats.headers ?? 0) + ", matched " + (stats.matched ?? 0) + ", opened " + stats.opened + ", more " + stats.more + ", saved prices " + answer.rows;
          await update({}, label + ": " + note + (answer.skipped ? " · " + answer.skipped : ""), Boolean(answer.skipped));
        }
        if (answer.skipped) {
          summary.held++;
          if (answer.state==="empty" || page.scan?.matched && !page.scan?.rows) summary.emptySection++;
          else if (answer.state==="unparsed") summary.unparsed++;
          else if (!page.html) summary.noSection++;
          continue;
        }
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
      if (!summary.errors && !summary.held && !summary.cached) patch.lastSuccessAt = endedAt;
      if (lastPriceAt) patch.lastPriceAt = lastPriceAt;
      await save(patch, "Round done: " + roundSummary(summary));
    });
  }
}

function send(kind, url, html, signal, scan) {
  return postJson(API_BASE + "/lines/collect", { "x-collector-key": COLLECTOR_KEY }, { kind, url, html, scan }, signal);
}

// Bound the entire visit, including a hung tabs.update or executeScript promise.
async function readWithRecovery(signal, url, kind, playerSections, controls) {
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
        return visit(visitController.signal, tabId, url, kind, playerSections, controls);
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
async function visit(signal, tabId, url, kind, playerSections, controls) {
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
    args: [kind, CONTENT_TIMEOUT_MS, playerSections ?? "player", expected, controls ?? {}]
  });
  signal.throwIfAborted();
  if (!result?.ok) throw Object.assign(new Error(result?.error ?? "Could not read the page"), { noService: result?.noService });
  return { html: result.html, scan: result.scan, note: result.note ?? null };
}

// Runs inside the Tipico page. Must not use anything from outside this function.
async function readPage(kind, timeoutMs, playerSections, expected, controls = {}) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = Date.now() + timeoutMs;
  const isExpected = () => location.pathname.replace(/\/$/, "") === expected;
  if (!isExpected()) return { ok: false, error: "The tab changed during navigation" };
  if (/no service/i.test(document.title)) {
    return { ok: false, noService: true, error: "Tipico shows 'No Service': this computer must be in Germany or Austria." };
  }
  if (kind === "list") {
    // Only structural counts go into diagnostics. Do not record page text,
    // cookies, account information, full HTML or the contents of the bet slip.
    const started = Date.now();
    const rows = new Map();
    const clean = el => (el?.textContent || "").replace(/\s+/g, " ").trim();
    function readRows() {
      let header = "", links = 0, previousHour = null, rollover = 0;
      const items = document.querySelectorAll('[data-testid="event-date-header"], a[href*="/event/"]');
      for (const el of items) {
        if (el.dataset.testid === "event-date-header") {
          header = clean(el).slice(0, 50);
          previousHour = null;
          rollover = 0;
          continue;
        }
        let url;
        try { url = new URL(el.href, location.href); } catch { continue; }
        if (url.origin !== location.origin || !url.pathname.startsWith(expected + "/event/")) continue;
        const gameId = url.pathname.slice(expected.length + 7).replace(/\/$/, "");
        if (!/^\d{1,15}$/.test(gameId)) continue;
        links++;
        lastLink = el;
        const teamBox = el.querySelector('[data-gtmid="teamNames"],[data-testid="teamNames"]');
        const names = [...teamBox?.querySelectorAll("span") ?? []]
          .filter(s => !s.querySelector("span")).map(clean).filter(Boolean);
        const label = el.getAttribute("aria-label")?.match(/^(.+?)\s+vs\.?\s+(.+?)(?:\s+event)?$/i);
        const [home, away] = names.length === 2 ? names : label?.slice(1) ?? [];
        if (!home || !away || home.length > 80 || away.length > 80) continue;
        const clock = clean(el.querySelector('[data-gtmid="dateTime"],[data-testid="dateTime"],time'));
        const live = Boolean(el.querySelector('[data-testid="live-indicator"],[data-status="live"]')) ||
          /^(?:[1-4]\s*\/\s*4|live\b|[1-4]Q\b|OT\b)/i.test(clock);
        const row = { gameId, home, away, live };
        const iso = el.querySelector("time[datetime]")?.getAttribute("datetime");
        const hm = clock.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
        // A date group can end at midnight (e.g. 22:30 then 00:00).
        // Require an observed evening-to-night transition in that same group;
        // never move an isolated past clock forward merely because it is past.
        if (hm && !live && header) {
          if (previousHour >= 18 && +hm[1] < 6) rollover = 1;
          previousHour = +hm[1];
        }
        if (iso && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(iso) && Number.isFinite(Date.parse(iso))) {
          row.startTime = new Date(iso).toISOString();
        } else if (hm && header) {
          // The clock is displayed in the browser's local time, not the server's.
          const local = new Date();
          local.setHours(+hm[1], +hm[2], 0, 0);
          const date = header.match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})?(?!\d)/);
          if (date) {
            const year = +date[3] || local.getFullYear() + (local.getMonth() === 11 && +date[2] === 1 ? 1 : 0);
            local.setFullYear(year, +date[2]-1, +date[1]);
            if (local.getDate() === +date[1] && local.getMonth() === +date[2]-1) {
              local.setDate(local.getDate()+rollover);
              row.startTime = local.toISOString();
            }
          } else {
            local.setDate(local.getDate()+rollover);
            // The server matches the source language labels at the input boundary.
            row.day = header.match(/^[a-z]{3,10}\b/i)?.[0].toLowerCase();
            row.today = local.toISOString();
            local.setDate(local.getDate()+1);
            row.tomorrow = local.toISOString();
          }
        }
        if (!rows.get(gameId)?.live && (live || row.startTime || row.day || !rows.has(gameId))) rows.set(gameId,row);
      }
      return links;
    }
    let previous = "", stable = 0, links = 0, scripts = [], html = "", lastLink, scrolledTo;
    for (;;) {
      if (!isExpected()) return { ok: false, error: "List tab changed" };
      if (/no service/i.test(document.title) || document.querySelector('[data-testid="access-denied"]')) {
        return { ok:false, noService:true, error:"NBA list: service unavailable or access verification required" };
      }
      scripts = [...document.querySelectorAll('script[type="application/ld+json"]')];
      const candidates = scripts.filter(s => s.textContent.includes("SportsEvent"));
      html = candidates.map(s => s.outerHTML).join("");
      // An incomplete or unrelated structured block can arrive before the NBA rows.
      const ready = candidates.some(script => {
        try {
          const data = JSON.parse(script.textContent);
          const events = Array.isArray(data) ? data : data?.["@graph"] ?? [data];
          return Array.isArray(events) && events.some(e => e?.["@type"] === "SportsEvent" &&
            (!e.about || /basketball/i.test(e.about)) && e.homeTeam && e.awayTeam && /\/event\/\d+/.test(e.url));
        } catch { return false; }
      });
      links = readRows();
      // Reveal virtualized rows without clicking links. Keep fixtures that
      // leave the viewport as the list grows.
      if (!ready && lastLink && scrolledTo !== lastLink.href) {
        scrolledTo = lastLink.href;
        lastLink.scrollIntoView?.({ block:"end" });
      }
      const signature = JSON.stringify([...rows.values()]);
      stable = signature === previous ? stable + 1 : 0;
      previous = signature;
      if (ready || Date.now() >= until || (rows.size && stable >= 3 && Date.now()-started >= 3500)) break;
      await sleep(500);
    }
    const busy = document.querySelectorAll('[aria-busy="true"],[data-testid*="skeleton" i]').length;
    const detail = `${scripts.length} JSON-LD scripts, ${links} NBA links, ${rows.size} rendered games, ${busy} loading indicators, ${document.readyState}, ${Date.now()-started} ms`;
    if (!html && !rows.size) {
      const challenge = document.querySelector('iframe[src*="captcha"]');
      if (challenge?.getBoundingClientRect().height > 100) {
        return { ok:false, noService:true, error:"NBA list requires verification: " + detail };
      }
      return { ok:false, error:"No game list on the NBA page: " + detail };
    }
    return { ok:true, html, scan:{ mode:"nba-list", events:[...rows.values()].slice(0,100) }, note:detail };
  }
  // The page may start with every accordion closed. Discover the controls
  // before requiring an odds row, and never click an outcome or a bet slip.
  const HEADER = '[data-testid="market-grouping-category-header"]';
  const ROW = '[data-testid="odds-row"]';
  const GROUP = '[data-testid$="-collapsed"],[data-testid$="-expanded"]';
  const wanted = new RegExp(playerSections, "i");
  const more = new RegExp("^(?:" + (controls.more || "show more|show all|view more|load more") + ")(?:\\s*\\(?\\d+\\)?)?$", "i");
  const title = el => (el?.textContent?.trim() || el?.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
  const safe = el => el && el.isConnected && !el.disabled && el.getAttribute("aria-disabled") !== "true" &&
    !el.closest(ROW + ',[data-testid="market-column"],a[href],form,[data-testid*="betslip" i]') &&
    !el.querySelector(ROW) && !el.hidden && el.getAttribute("aria-hidden") !== "true";
  const groups = () => {
    const result = [...document.querySelectorAll(GROUP)].filter(g => g.querySelector(HEADER));
    // Not all event layouts give the accordion wrapper a state suffix.
    for (const header of document.querySelectorAll(HEADER)) {
      if (!header.closest || header.closest(GROUP)) continue;
      const wrapper = header.parentElement;
      if (wrapper && !result.includes(wrapper) && wrapper.querySelectorAll(HEADER).length===1) result.push(wrapper);
    }
    return result;
  };
  const collapsed = g => g.dataset.testid?.endsWith("-collapsed") ||
    g.querySelector(HEADER)?.getAttribute?.("aria-expanded")==="false";
  const playerGroup = g => wanted.test(g.dataset.testid) || wanted.test(title(g.querySelector(HEADER)));
  const labels = g => [...g.querySelectorAll("span")].filter(s => !s.childElementCount)
    .map(title).filter(text => /^[^()]{2,80} \((?![\d.,]+\))[^()]{2,60}\) .{2,100}$/.test(text));
  const keyOf = g => (g.dataset.testid || title(g.querySelector(HEADER))).replace(/-(collapsed|expanded)$/, "");
  const candidates = all => {
    const matching = all.filter(g => playerGroup(g) || (g.querySelector(ROW) && labels(g).length));
    return matching.filter(g => !matching.some(parent => parent !== g && parent.contains(g)));
  };
  const countPlayers = selected => new Set(selected.flatMap(g => labels(g))
    .map(s => s.replace(controls.overUnder || "Over/Under", "Over/Under").replace(controls.points || "Points", "Points"))
    .filter(s => /\) Over\/Under \d+(?:[.,]\d+)? Points$/i.test(s))
    .map(s => s.split(" (")[0])).size;
  const opened = new Set();
  const pendingPlayers = new Set();
  const attempts = new Map();
  const snapshots = new Map();
  const scan = { initial: 0, final: 0, opened: 0, more: 0, complete: false };
  let first = true;
  let triedTab = false;
  let previous = "";
  let changedAt = Date.now();
  let playerChangedAt = changedAt;
  let nextClick = 0;
  let scrolled = false;
  let foundMarkets = false;
  const started = Date.now();

  while (Date.now() < until) {
    if (!isExpected()) return { ok: false, error: "Game tab changed" };
    if (/no service/i.test(document.title)) return { ok:false, noService:true, error:"Tipico shows 'No Service' on the game page" };
    const all = groups();
    const selected = candidates(all);
    scan.headers=all.length;
    scan.matched=selected.length;
    scan.rows=selected.reduce((size,g)=>size+g.querySelectorAll(ROW).length,0);
    const now = Date.now();
    if (all.length || document.querySelector(ROW)) foundMarkets = true;
    if (selected.length && first) {
      scan.initial = countPlayers(selected);
      first = false;
    }
    // Keep the best snapshot of each group even on single-open accordions.
    // Take the most recent prices when the set of rows is unchanged.
    const signature = [];
    const indexes = new Map();
    const groupIds = new Map();
    for (const g of all) {
      const base = keyOf(g);
      const index = indexes.get(base) ?? 0;
      indexes.set(base, index + 1);
      groupIds.set(g, base + ":" + index);
    }
    for (const g of selected) {
      const key = groupIds.get(g);
      const rows = g.querySelectorAll(ROW).length;
      const names = labels(g);
      if (playerGroup(g) && !rows && !snapshots.has(key)) pendingPlayers.add(key);
      if (rows) pendingPlayers.delete(key);
      signature.push([key, rows, names]);
      if (rows && rows >= (snapshots.get(key)?.rows ?? 0)) {
        snapshots.set(key, { rows, node: g.cloneNode(true) });
      }
    }
    const structure = JSON.stringify([all.map(keyOf), signature]);
    if (structure !== previous) {
      previous = structure;
      playerChangedAt = changedAt = now;
      scrolled = false;
    }
    const busy = selected.some(g => g.matches('[aria-busy="true"]') ||
      g.querySelector('[aria-busy="true"],[role="progressbar"],[data-testid*="skeleton" i]'));
    scan.busy=Number(busy);
    const click = (el, moreButton = false, playerAction = true) => {
      el.scrollIntoView({ block: "center" });
      el.click();
      if (moreButton) scan.more++; else scan.opened++;
      nextClick = now + 650;
      changedAt = now;
      if (playerAction) playerChangedAt = now;
      scrolled = false;
    };

    if (now >= nextClick) {
      // Always open the player header, including when the collapsed group
      // already holds one or more preview prices.
      const ordered = [...all].sort((a,b) => Number(playerGroup(b)) - Number(playerGroup(a)));
      const closed = ordered.find(g => collapsed(g) &&
        !opened.has(groupIds.get(g)) && safe(g.querySelector(HEADER)));
      let pending;
      for (const group of selected) {
        const controlsInGroup = group.querySelectorAll('button,[role="button"],[aria-expanded="false"],[data-testid*="more" i]');
        for (const el of controlsInGroup) {
          if (!safe(el) || el.closest(HEADER) || el.closest('[data-testid*="selection" i], [data-testid*="outcome" i]') || el.getAttribute("aria-expanded") === "true") continue;
          const label = title(el);
          const id = el.dataset.testid || "";
          const isMore = more.test(label) || /^(?:show|load|view)-(?:all|more)(?:-markets|-players)?$/i.test(id);
          const nested = el.getAttribute("aria-expanded") === "false" &&
            !el.querySelector('[data-testid="market-column"]') &&
            (wanted.test(label) || /points|market|group|category|accordion/i.test(id + " " + label) ||
              (controls.points && label.includes(controls.points)));
          if (!isMore && !nested) continue;
          const key = [groupIds.get(group), id, label, group.querySelectorAll(ROW).length].join("|");
          pending = { el, key, isMore };
          break;
        }
        if (pending) break;
      }
      if (closed && playerGroup(closed)) {
        opened.add(groupIds.get(closed));
        click(closed.querySelector(HEADER));
      } else if (pending) {
        const { el, key, isMore } = pending;
        const attempt = attempts.get(key) ?? { count: 0, at: 0 };
        if (!busy && attempt.count < 2 && now - attempt.at >= 1400) {
          attempts.set(key, { count: attempt.count + 1, at: now });
          click(el, isMore);
        } else if (!busy && attempt.count >= 2 && now - attempt.at >= 2400) {
          scan.stalled=1;
          break; // A stalled control is not a complete market.
        }
      } else if (!selected.length && !triedTab && now - started >= 1000) {
        const tab = [...document.querySelectorAll('[role="tab"],button')].find(el =>
          safe(el) && !el.closest(HEADER) && el.getAttribute("aria-selected") !== "true" &&
          title(el).length < 40 && wanted.test(title(el)));
        if (tab) { triedTab = true; click(tab); }
        else if (closed) { opened.add(groupIds.get(closed)); click(closed.querySelector(HEADER)); }
        else if (now - started >= 12500 && foundMarkets) break;
      } else if (closed && !busy && (!selected.length || now - playerChangedAt >= (pendingPlayers.size ? 5000 : 2100))) {
        // Check other market headers too; some events have different labels.
        opened.add(groupIds.get(closed));
        click(closed.querySelector(HEADER), false, false);
      } else if (!closed && !busy && scrolled && now - changedAt >= 2300 &&
                 ((snapshots.size && !pendingPlayers.size) || now - started >= 9000)) {
        scan.complete = snapshots.size > 0 && !pendingPlayers.size && selected.every(g =>
          g.querySelector(ROW) || collapsed(g));
        break;
      }
    }

    if (!scrolled && now >= nextClick) {
      for (const g of selected) {
        const last = [...g.querySelectorAll(ROW)].at(-1) ?? g;
        last.scrollIntoView({ block: "end" });
      }
      if (!selected.length) {
        all.at(-1)?.scrollIntoView({ block: "end" });
        window.scrollTo(0, document.documentElement.scrollHeight);
      }
      scrolled = true;
    }
    await sleep(350);
  }
  if (!isExpected()) return { ok: false, error: "Game tab changed" };
  if (!foundMarkets) return { ok: false, error: `No markets loaded on the game page: ${scan.headers ?? 0} headers, ${scan.rows ?? 0} rows, ${scan.busy ?? 0} loading, ${Date.now()-started} ms` };
  if (!snapshots.size && first) return { ok: true, html: "", scan, note: "No player markets detected" };
  const captured = [...snapshots.values()].map(snapshot => snapshot.node);
  scan.final = countPlayers(captured);
  const html = captured.map(copy => {
    copy.querySelectorAll("svg, img, script, iframe, input").forEach(el => el.remove());
    copy.querySelectorAll("*").forEach(el => {
      el.removeAttribute("class");
      el.removeAttribute("style");
    });
    return copy.outerHTML;
  }).join("");
  return { ok: true, html, scan, note: scan.complete ? null : "Incomplete player market; previous prices retained" };
}
