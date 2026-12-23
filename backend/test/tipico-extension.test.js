// Offline MV3 tests: simulate alarm delivery and worker replacement, not just
// the parser. Network responses and Chrome APIs are entirely in memory.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { tipicoHealth } from "../../frontend/src/common/tipicoHealth.js";

const source = (file) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");
const background = source("extensions/tipico/background.js").replace(/^import .*$/gm, "");
const remote = source("extensions/common/remote.js").replace(/^export /gm, "");
const listUrl = "https://sports.tipico.de/de/alle/basketball/usa/nba";
const gameUrl = listUrl + "/event/123?t=match&eventPanelMode=2";
const flush = () => new Promise((resolve) => setImmediate(resolve));
const response = (data, status = 200) => ({ ok: status === 200, status, json: async () => data });

async function worker(initial = {}, stored = {}) {
  let now = Date.UTC(2026, 11, 22);
  let seq = 0;
  const timers = new Map();
  const alarms = new Map([["tipico-round", { periodInMinutes: 5 }]]);
  const local = { state: { running: true, startedAt: now, ...initial }, ...stored };
  const session = {};
  const tabs = new Map();
  const calls = [];
  const listeners = [];
  let message;
  const storage = (obj) => ({
    get: async (key) => structuredClone({ [key]: obj[key] }),
    set: async (patch) => Object.assign(obj, structuredClone(patch)),
    remove: async (key) => { delete obj[key]; }
  });
  const chrome = {
    storage: { local: storage(local), session: storage(session) },
    alarms: {
      get: async (key) => alarms.get(key),
      create: async (key, value) => alarms.set(key, value),
      clear: async (key) => alarms.delete(key),
      onAlarm: { addListener: (f) => listeners.push(f) }
    },
    runtime: {
      getManifest: () => ({ version: "1.7.0" }),
      onInstalled: { addListener() {} }, onStartup: { addListener() {} },
      onMessage: { addListener: (f) => { message = f; } }
    },
    tabs: {
      create: async (opts) => {
        const tab = { ...opts, id: ++seq };
        tabs.set(tab.id, tab);
        return tab;
      },
      update: async (id, patch) => Object.assign(tabs.get(id), patch),
      get: async (id) => tabs.get(id),
      remove: async (id) => tabs.delete(id)
    },
    scripting: {
      executeScript: async ({ func }) => [{ result: func.name === "readPage" ?
        { ok: true, html: '<div data-testid="odds-row"></div>' } : true }]
    }
  };
  const normal = (url, init) => {
    if (url.endsWith("/heartbeat")) return response({ command: null });
    return JSON.parse(init.body).kind === "list"
      ? response({ games: [{ name: "A vs B", url: gameUrl }], roundMinutes: 5 })
      : response({ rows: JSON.parse(init.body).html ? 6 : 0 });
  };
  const env = {
    chrome, console: { error() {} }, self: { addEventListener() {} }, AbortController, URL, structuredClone, crypto,
    API_BASE: "https://api.invalid", COLLECTOR_KEY: "test", CONTROL_KEY: "test", LIST_URL: listUrl,
    englishLogLine: String,
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    },
    fetch: (url, init) => {
      calls.push(JSON.parse(init.body));
      return env.respond(url, init);
    },
    respond: normal,
    setTimeout: (f, ms) => { timers.set(++seq, { f, at: now + ms }); return seq; },
    clearTimeout: (id) => timers.delete(id)
  };
  const ctx = vm.createContext(env);
  vm.runInContext(`const { setupRemote, postJson } = (() => { ${remote}; return { setupRemote, postJson }; })();\n${background}`, ctx);
  const tick = async (ms) => {
    const end = now + ms;
    await flush();
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].f();
      await flush();
    }
    now = end;
    await flush();
  };
  const alarm = async (name) => {
    for (const f of listeners) f({ name });
    await flush();
  };
  const command = (type) => new Promise(resolve => message({ type }, {}, resolve));
  await flush();
  return { alarm, command, tick, env, alarms, chrome, calls, local, tabs, session, normal, ctx };
}

test("watchdog restores missing alarms and runs only one round; Stop survives repair", async () => {
  const w = await worker();
  w.alarms.clear();
  await w.alarm("tipico-watch");
  await w.alarm("tipico-round");
  await w.tick(2000);
  for (const name of ["remote-heartbeat", "tipico-round", "tipico-watch"]) assert.ok(w.alarms.has(name));
  assert.deepEqual(w.calls.map(x => x.kind), ["list", "game"]);
  assert.equal(w.local.state.lastRound.prices, 6);
  assert.ok(w.local.state.incidents.some(x => x.includes("alarm restored")));
  await w.command("stop");
  await w.tick(700000);
  await w.alarm("tipico-watch");
  await w.alarm("tipico-round");
  assert.equal(w.alarms.has("tipico-round"), false);
  assert.equal(w.calls.length, 2);
});

test("an interrupted worker recovers immediately, and a stale schedule gets another round", async () => {
  const w = await worker({ busySince: Date.UTC(2026, 11, 21), stage: "Reading 2/3" });
  await w.tick(2000);
  assert.ok(w.local.state.incidents.some(x => x.includes("Worker interrupted")));
  assert.equal(w.local.state.busySince, null);
  await w.tick(601000);
  await w.alarm("tipico-watch");
  await w.tick(2000);
  assert.equal(w.calls.filter(x => x.kind === "game").length, 2);
});

test("hung heartbeat aborts twice, then the next successful contact restarts collection", async () => {
  const w = await worker();
  w.env.respond = (_, { signal }) => new Promise((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  await w.alarm("remote-heartbeat");
  await w.tick(22000);
  assert.equal(w.calls.length, 2);
  assert.match(w.local.remote.lastError, /timed out/);
  w.env.respond = w.normal;
  await w.tick(10000);
  await w.alarm("remote-heartbeat");
  await w.tick(2000);
  assert.equal(w.local.remote.lastError, null);
  assert.equal(w.local.state.lastRound.prices, 6);
  await w.alarm("remote-heartbeat");
  assert.ok(w.calls.at(-1).log.some(line => line.includes("Connection restored")));
});

test("temporary upload failure retries once; 401 and 429 never retry", async () => {
  for (const code of [503, 401, 429]) {
    const w = await worker();
    w.env.respond = (url, init) => w.calls.length === 1 ? response({}, code) : w.normal(url, init);
    await w.alarm("tipico-round");
    await w.tick(4000);
    assert.equal(w.calls.length, code === 503 ? 3 : 1);
    assert.equal(w.local.state.lastRound.errors, code === 503 ? 0 : 1);
  }
});

test("hung tab is replaced once; an unrelated tab is never closed", async () => {
  const w = await worker();
  w.session.collectorTab = 999;
  w.tabs.set(999, { id: 999, pinned: true, url: "https://example.org/" });
  const read = w.chrome.scripting.executeScript;
  let stalled;
  w.chrome.scripting.executeScript = (params) => {
    stalled ??= params.target.tabId;
    return params.target.tabId === stalled ? new Promise(() => {}) : read(params);
  };
  await w.alarm("tipico-round");
  await w.tick(63000);
  assert.equal(w.tabs.get(999).url, "https://example.org/");
  assert.ok(!w.tabs.has(stalled));
  assert.equal(w.tabs.size, 2);
  assert.equal(w.local.state.lastRound.prices, 6);
});

test("stop cancels in-flight work and a restart cannot be overwritten by the previous round", async () => {
  const w = await worker();
  await w.alarm("tipico-round");
  await w.tick(600);
  await w.command("stop");
  await w.command("start");
  await w.alarm("tipico-round");
  await w.tick(2000);
  assert.deepEqual(w.calls.map(x => x.kind), ["list", "list", "game"]);
  assert.equal(w.local.state.running, true);
  assert.equal(w.local.state.lastRound.errors, 0);
});

test("no player section is not an upload error, and does not invent a last price time", async () => {
  const w = await worker();
  const read = w.chrome.scripting.executeScript;
  w.chrome.scripting.executeScript = (p) => p.args[0] === "game" ? [{ result: { ok: true, html: "", note: "No players" } }] : read(p);
  await w.alarm("tipico-round");
  await w.tick(2000);
  const state = w.local.state;
  assert.equal(state.lastRound.noSection, 1);
  assert.equal(state.lastRound.errors, 0);
  assert.equal(state.lastPriceAt, undefined);
  await w.alarm("remote-heartbeat");
  const client = { ...w.calls.at(-1), online: true };
  const now = w.env.Date.now();
  assert.equal(tipicoHealth(client, now)[1], "No player sections found");
  assert.equal(tipicoHealth(client, now + 610000)[1], "No completed round for 10+ min");
  assert.equal(tipicoHealth({ ...client, online: false }, now)[1], "No heartbeat");
});

test("overdue in-flight round is replaced; the previous job cannot publish a late page", async () => {
  const w = await worker();
  const original = w.chrome.scripting.executeScript;
  let release;
  w.chrome.scripting.executeScript = () => new Promise(resolve => { release = resolve; });
  await w.alarm("tipico-round");
  await w.tick(600);
  w.local.state.busySince -= 601000;
  w.chrome.scripting.executeScript = original;
  await w.alarm("tipico-watch");
  release([{ result: true }]);
  await w.tick(2000);
  assert.deepEqual(w.calls.map(r => r.kind), ["list", "game"]);
  assert.ok(w.local.state.incidents.some(line => line.includes("Round timed out")));
});

test("API acknowledgement follows a successful command, not a failed start", async () => {
  const w = await worker({ running: false });
  w.env.COLLECTOR_KEY = "";
  const command = { id: "start-id", action: "start" };
  w.env.respond = (_, init) => response({ command: JSON.parse(init.body).ackedCommandId === command.id ? null : command });
  await w.alarm("remote-heartbeat");
  assert.equal(w.local.remote.lastCommandId, undefined);
  assert.match(w.local.remote.commandError, /Missing collector key/);
  assert.equal(w.local.state.running, false);
  w.env.COLLECTOR_KEY = "test";
  await w.alarm("remote-heartbeat");
  assert.equal(w.local.state.running, true);
  assert.equal(w.calls.at(-1).ackedCommandId, command.id);
  assert.equal(w.local.remote.commandError, null);
});

test("a missing player group is given a second chance after a stable first paint", async () => {
  const w = await worker({ running: false });
  const path = "/de/alle/basketball/usa/nba/event/123";
  const t = w.env.Date.now();
  const row = { scrollIntoView() {} };
  const section = {
    dataset: { testid: "player-expanded" },
    querySelector: selector => selector.includes("odds-row") || selector.includes("category-header") ? row : null,
    querySelectorAll: selector => selector.includes("odds-row") ? [row] : [],
    contains: () => false, matches: () => false,
    cloneNode: () => ({ querySelectorAll: () => [], outerHTML: '<div data-testid="odds-row"></div>' })
  };
  w.env.location = { pathname: path };
  w.env.window = { scrollTo() {} };
  w.env.document = {
    title: "Basketball", documentElement: { scrollHeight: 12 }, querySelector: () => ({}),
    querySelectorAll: q => q.includes("collapsed") && w.env.Date.now() - t >= 4500 ? [section] : []
  };
  const result = w.ctx.readPage("game", 15000, "player", path);
  await w.tick(9000);
  assert.ok((await result).scan.complete);
  assert.match((await result).html, /odds-row/);
});

test("guard recovers from prolonged failed rounds without retrying on every watch", async () => {
  const w = await worker();
  w.env.respond = () => response({}, 503);
  await w.tick(590000);
  await w.alarm("tipico-round");
  await w.tick(12000);
  assert.equal(w.local.state.lastRound.errors, 1);
  await w.alarm("tipico-watch");
  await w.tick(3000);
  assert.equal(w.calls.length, 4);
  await w.alarm("tipico-watch");
  await w.tick(3000);
  assert.equal(w.calls.length, 4);
});

test("no service is a site error, not a reason to keep recreating tabs", async () => {
  const w = await worker();
  w.chrome.scripting.executeScript = async p => [{ result: p.func.name === "readPage"
    ? { ok: false, noService: true, error: "No Service" } : true }];
  await w.alarm("tipico-round");
  await w.tick(3000);
  assert.equal(w.local.state.lastRound.errors, 1);
  assert.equal(w.calls.length, 0);
  assert.deepEqual(w.local.state.incidents.length, 1);
  assert.match(w.local.state.incidents[0], /No Service/);
});

test("a preview is expanded, nested and more controls are followed, and outcomes are never clicked", async () => {
  const w = await worker({running:false});
  const path = "/event/123";
  const labels = [];
  const rows = [];
  const add = key => {
    labels.push({ textContent: key + " (Team) Over/Under 10.5 Points" });
    rows.push({ scrollIntoView() {} });
  };
  add("First Player");
  let stage = 0;
  const clicks = [];
  const button = (text, action) => ({
    textContent:text, dataset:{}, isConnected:true, hidden:false, getAttribute:attr => attr==="aria-expanded"?"false":null,
    closest:()=>null, querySelector:()=>null, scrollIntoView() {},
    click:()=>{ clicks.push(text); action(); }
  });
  const header=button("Player",()=>{section.dataset.testid="player-expanded";stage=1;});
  const child=button("Points",()=>{stage=2;});
  const more=button("Show more",()=>{stage=3;w.env.setTimeout(()=>add("Second Player"),1400);});
  const outcome=button("Show more",()=>assert.fail("Clicked an outcome"));
  outcome.closest=selector=>selector.includes("odds-row")?{}:null;
  const section={
    dataset:{testid:"player-collapsed"}, matches:()=>false, contains:()=>false,
    querySelector:s=>s.includes("category-header")?header:s.includes("odds-row")?rows[0]:null,
    querySelectorAll:s=>s==="span"?labels:s.includes("odds-row")?rows:[outcome,...(stage===1?[child]:stage===2?[more]:[])],
    cloneNode:()=>({outerHTML:rows.map(()=>'<div data-testid="odds-row"></div>').join(""),
      querySelectorAll:((snapshot)=>s=>s==="span"?snapshot:[])([...labels])})
  };
  w.env.location={pathname:path};
  w.env.document={title:"Basketball",querySelectorAll:()=>[section]};
  const pending=w.ctx.readPage("game",25000,"player",path);
  await w.tick(11000);
  const {scan}=await pending;
  assert.deepEqual(clicks,["Player","Points","Show more"]);
  assert.deepEqual([scan.initial,scan.final,scan.opened,scan.more,scan.complete],[1,2,2,1,true]);
});

test("held snapshots are reported separately and never counted as saved prices", async () => {
  const w=await worker();
  const normal=w.env.respond;
  w.env.respond=(url,init)=>JSON.parse(init.body).kind==="game"
    ? response({rows:0,players:1,skipped:"Incomplete page"}) : normal(url,init);
  await w.alarm("tipico-round");
  await w.tick(2000);
  assert.equal(w.local.state.lastRound.held,1);
  assert.equal(w.local.state.lastRound.prices,0);
  assert.equal(w.local.state.lastPriceAt,undefined);
  await w.alarm("remote-heartbeat");
  assert.equal(tipicoHealth({...w.calls.at(-1),online:true},w.env.Date.now())[1],"Incomplete snapshots held");
});
