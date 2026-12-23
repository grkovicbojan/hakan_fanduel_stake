import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const script = readFileSync(new URL("../../extensions/fanduel/content.js", import.meta.url), "utf8");

// Simulate Chrome messages with a virtual clock. The page mounts Show more only
// after opening the accordion, then reuses that button to load a second batch.
async function capture(stuck) {
  let now = 0;
  let openedAt = null;
  let clicks = 0;
  let listener;
  const header = {
    isConnected: true,
    getAttribute: (key) => key === "aria-expanded" ? String(openedAt !== null) : null,
    click: () => { openedAt = now; }
  };
  const button = {
    isConnected: true,
    getAttribute: (key) => key === "aria-label" ? "Show more" : null,
    click: () => { clicks++; }
  };
  const list = {
    querySelectorAll: () => {
      if (openedAt === null) return [header];
      if (now - openedAt < 700 || (!stuck && clicks >= 2)) return [];
      return [button];
    },
    cloneNode: () => ({ querySelectorAll: () => [], outerHTML: "<ul></ul>" })
  };
  vm.runInNewContext(script, {
    window: { location: { hostname: "sportsbook.fanduel.com" } },
    document: { querySelectorAll: () => [header], querySelector: () => list },
    chrome: { runtime: { onMessage: { addListener: (fn) => { listener = fn; } } } },
    Date: { now: () => now },
    setTimeout: (fn, delay) => { now += delay; fn(); }
  });
  const send = (type) => new Promise((resolve) => listener({ type }, null, resolve));
  assert.equal((await send("COUNT_TARGETS")).targetHitCount, 1);
  assert.equal(openedAt, null);
  const result = await send("GET_PAGE_HTML");
  assert.equal(result.html, "<ul></ul>");
  return { clicks, now };
}

test("FanDuel waits for delayed Show more and clicks again for the next batch", async () => {
  assert.equal((await capture(false)).clicks, 2);
});

test("FanDuel bounds retries when Show more stays visible", async () => {
  const { clicks, now } = await capture(true);
  assert.ok(clicks > 0 && clicks <= 8);
  assert.ok(now <= 8250);
});

test("Phase 2: mark the current event live without treating a navigation label as a score", async () => {
  for (const [text, expected] of [["Live betting", false],["Q2 · 02:40",true],["4th quarter",true],["7:00 PM",false]]) {
    let listener;
    const clone = { querySelectorAll: () => [], outerHTML: "<ul></ul>", setAttribute(k,v) {this.outerHTML = '<ul '+k+'="'+v+'"></ul>';} };
    const list = { cloneNode: () => clone };
    vm.runInNewContext(script, {
      window: { location: { hostname: "sportsbook.fanduel.com" } },
      document: { querySelectorAll: () => [], querySelector: s => s.includes("scoreboard") ? { innerText:text } : list },
      chrome: { runtime: { onMessage: { addListener: fn => {listener=fn;} } } }
    });
    const result = await new Promise(resolve=>listener({type:"GET_PAGE_HTML"},null,resolve));
    assert.equal(result.html.includes('data-phase2-live="true"'),expected);
  }
});
