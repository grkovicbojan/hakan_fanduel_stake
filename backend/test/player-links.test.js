import assert from "node:assert/strict";
import { test } from "node:test";
import { marketTarget, playerUrl, american } from "../../frontend/src/projects/tipico-phase-2/fanduel.js";

const base = { fdGame: "123", fdUrl: "https://sportsbook.fanduel.com/basketball/nba/away-@-home-123",
  player: "D'Angelo Russell", side: "under", kind: "main", fdLine: 15.5, fdOdds: 1 + 100 / 125 };
const args = row => new URLSearchParams(new URL(playerUrl(row)).hash.slice(1).split(":~:")[0]);

test("the finder preserves the game, exact player and direction, and keeps target data in a fragment", () => {
  const u = new URL(playerUrl(base));
  assert.equal(u.origin + u.pathname, base.fdUrl);
  assert.equal(u.search, "?tab=player-points");
  assert.deepEqual(Object.fromEntries(args(base)), { omfd: "1", game: "123", player: base.player,
    market: "main", side: "under", line: "15.5", price: "-125" });
  assert.equal(american(2.06), "+106");
  assert.equal(american(null), "");
  assert.equal(marketTarget(base).title, "Player Points");
});

test("an actual ALT targets its named market; an estimate redirects only to the real main", () => {
  const alt = { ...base, kind: "alt", reference: 14.5 };
  assert.equal(marketTarget(alt).title, base.player + " - Alt Points");
  assert.equal(args(alt).get("market"),"alt");
  const estimated = { ...alt, model: { fair: 1.85 }, fdOdds: null };
  assert.equal(args(estimated).get("market"), "main");
  assert.equal(args(estimated).get("line"), "14.5");
  assert.equal(args(estimated).get("price"), "");
  assert.equal(playerUrl({ ...estimated, reference:null }), null);
});

test("a missing offer, mismatched game or untrusted URL cannot create a locator", () => {
  assert.equal(playerUrl({ ...base, fdGame:"333" }),null);
  assert.equal(playerUrl({ ...base, fdLine:null }),null);
  for (const url of ["https://other.example/basketball/nba/away-@-home-123","javascript:alert(1)","not a URL"]) {
    assert.equal(playerUrl({ ...base, fdUrl:url }),null);
  }
});

import { readFileSync } from "node:fs";
import vm from "node:vm";

const finder = readFileSync(new URL("../../extensions/fanduel/player-finder.js", import.meta.url), "utf8");

test("the finder opens the tab, expands only the requested market and never clicks an outcome", async () => {
  let clock = 0;
  let selected = false;
  let open = false;
  let extra = 0;
  const actions = [];
  const element = (label, attrs, click) => ({
    isConnected:true, getAttribute:key => key === "aria-label" ? label : attrs[key] ?? null,
    hasAttribute:key => Object.hasOwn(attrs, key),
    getClientRects:()=>[{}], closest:() => null,
    scrollIntoView() { actions.push("scroll " + label); },
    click() { actions.push("click " + label); click(); }
  });
  const tab = element("Player Points", {role:"tab"}, () => {selected = true;});
  const header = element("Player Points", {"aria-expanded":"false"}, () => {
    open = true;
    const original = header.getAttribute;
    header.getAttribute = key => key === "aria-expanded" ? "true" : original(key);
  });
  const more = element("Show more", {}, () => extra++);
  const outcome = element(base.player + ", Under 15.5, -125 Odds", {"aria-selected":"false"}, () => assert.fail());
  const wrong = element(base.player + ", Over 15.5, -130 Odds", {"aria-selected":"false"}, () => assert.fail());
  const section = {querySelectorAll: selector => selector.includes("Show more") ? [more] : extra >= 2 ? [wrong,outcome] : []};
  header.closest = selector => selector.startsWith("li,") ? section : null;
  const root = {querySelectorAll: selector => selector.startsWith("[aria-expanded]") ? selected ? [header] : [] : [tab]};
  const done = Promise.withResolvers();
  vm.runInNewContext(finder, {
    location: new URL(playerUrl(base)), URL, URLSearchParams,
    document: {querySelector:()=>root, createElement:()=>({style:{},setAttribute(){},remove(){}}),body:{appendChild(){}}},
    getComputedStyle:()=>({visibility:"visible"}), Date:{now:()=>clock},
    setTimeout:(fn,ms)=>{clock+=ms;fn();}, completion:done.resolve
  });
  assert.match(await done.promise,/MAIN.*UNDER 15.5.*Located/);
  assert.ok(open);
  assert.deepEqual(actions.filter(x=>x.startsWith("click")),["click Player Points","click Player Points","click Show more","click Show more"]);
  assert.equal(actions.at(-1),"scroll D'Angelo Russell, Under 15.5, -125 Odds");
});

test("Chrome captures the player before a page rewrite and scrolls past delayed milestones without clicking odds", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../../extensions/fanduel/manifest.json", import.meta.url)));
  assert.equal(manifest.content_scripts.find(s => s.js.includes("player-finder.js")).run_at, "document_start");
  const location = new URL(playerUrl(base));
  let ready;
  let scanned = false;
  const done = Promise.withResolvers();
  const element = label => ({
    isConnected: true, closest: () => null, getAttribute: k => k === "aria-label" ? label : null,
    getClientRects: () => [{}], click: () => assert.fail("May not click a price or milestone")
  });
  const earlier = { ...element("5+ Points"), scrollIntoView: () => { scanned = true; } };
  let located = false;
  const quote = { ...element(base.player + ", Under 15.5, -125 Odds"),
    getBoundingClientRect: () => ({ top: 250, bottom: 290 }), scrollIntoView: () => { located = true; } };
  const group = { querySelectorAll: () => [quote] };
  const head = { ...element("Player Points"), closest: s => s.startsWith("li,") ? group : null };
  const root = { querySelectorAll: s => s.startsWith("li ") ? [earlier] :
    s.startsWith("[aria-expanded]") && scanned ? [head] : [] };
  let now = 0;
  const document = { readyState: "loading", addEventListener: (type, fn) => { ready = fn; },
    querySelector: () => root, createElement: () => ({ setAttribute() {}, style: {}, remove() {} }),
    body: { appendChild: el => done.resolve(el.textContent) } };
  vm.runInNewContext(finder, { location, URL, URLSearchParams, document, window: { innerHeight: 800, addEventListener() {} },
    Date: { now: () => now }, getComputedStyle: () => ({ visibility: "visible" }), setTimeout: (fn,ms) => { now += ms; fn(); } });
  assert.equal(scanned, false);
  location.hash = "";
  ready();
  assert.match(await done.promise, /MAIN.*UNDER 15.5.*Located/);
  assert.ok(scanned && located);
});
