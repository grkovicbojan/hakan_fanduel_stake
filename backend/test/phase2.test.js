import test from "node:test";
import assert from "node:assert/strict";
import { project, estimate, fairOdds, valuePercent } from "../src/projects/tipico-phase-2/compare.js";
import { telegram, telegramConfig, validSubscription, categories, message } from "../src/projects/tipico-phase-2/notify.js";
import { american } from "../../frontend/src/projects/tipico-phase-2/fanduel.js";
import { mediaMatches } from "../src/projects/tipico-phase-2/media.js";
import { orderBy, elapsed } from "../../frontend/src/projects/tipico-phase-2/tools.js";

const quote = (book, line, odds, side = "over", source = "main") => ({
  book, line, odds, side, source, game_id: book, teams_key: "a-b", game_name: "A @ B", market: "points",
  player_key: "dylanharper", player_name: "Dylan Harper", last_seen_at: new Date(),
  page_url: book === "fanduel" ? "https://sportsbook.fanduel.com/g" : "https://sports.tipico.de/g"
});
const fd = (...args) => quote("fanduel", ...args);
const tp = (...args) => quote("tipico", ...args);
const feed = rows => project(rows,true).filter(r => r.relevant);

test("1-2: durations and all six sorts, missing values last", () => {
  assert.equal(elapsed(new Date(0).toISOString(), 61000),"1m 1s");
  for (const key of ["firstAt","changedAt","start","lineDiff","oddsDiff","ev"]) {
    const a = { [key]: key.endsWith("At") || key === "start" ? "2026-03-04" : 2 };
    const b = { [key]: typeof a[key] === "string" ? "2026-03-03" : 1 };
    assert.deepEqual([b,{},a].sort(orderBy(key,-1)),[a,b,{}]);
    assert.deepEqual([a,{},b].sort(orderBy(key,1)),[b,a,{}]);
  }
});
test("Jamal Murray: an Over-only alternate ladder must not replace the main Under quote", () => {
  const prices = [-205,-158,-125,102,124,154,188];
  const ladder = prices.map((n,i)=>fd(20.5+i,n<0 ? 1-100/n : 1+n/100,"over","alt"));
  const rows = feed([fd(22.5,1.8),fd(22.5,1+100/106,"under"),...ladder,tp(23.5,1.85),tp(23.5,1.85,"under")]
    .map(r=>({...r,player_name:'Jamal Murray',player_key:'jamalmurray'})));
  assert.deepEqual(rows.map(r=>[r.kind,r.side,r.fdLine,american(r.fdOdds),r.tpLine,r.tpOdds]),
    [["main","under",22.5,"-106",23.5,1.85]]);
  assert.equal(american(ladder[2].odds),"-125");
});

test("3: a matching ALT replaces the different main while preserving its reference", () => {
  const rows = feed([fd(15.5,1.7),tp(14.5,2),fd(14.5,1.8,"over","alt"),fd(14.5,1.6,"under","alt")]);
  assert.deepEqual(rows.map(r => [r.kind,r.fdLine,r.tpLine,r.fdOdds]), [["alt",14.5,14.5,1.8]]);
  assert.equal(rows[0].reference,15.5);
  assert.ok(rows[0].ev >= 2);
});
test("4: include equal lines with better prices and preserve unpaired sides and the direction rule", () => {
  const rows = [fd(20.5,1.7),tp(20.5,2),fd(20.5,2,"under"),tp(20.5,1.7,"under")];
  assert.equal(project(rows).length,2);
  assert.deepEqual(feed(rows).map(r=>r.side),["over"]);
  assert.equal(project([tp(20.5,1.8)])[0].fdLine,null);
  assert.equal(feed([fd(19.5,1.8),tp(20.5,1.9)]).length,0);
  assert.equal(feed([fd(19.5,1.8,"under"),tp(20.5,1.8,"under")]).length,1);
  assert.equal(feed([fd(19.5,1.8),tp(17.5,1.81)]).length,1);
  assert.equal(feed([fd(19.5,1.8),tp(17.5,1.81),{...fd(21,2),game_id:"another"}]).length,0);
});
test("6-7: full precision, no second adjustment, neutral, negative, different rules, unconfirmed", () => {
  assert.equal(fairOdds(1.70).toFixed(4),"1.8190");
  assert.equal(fairOdds(1.819,true),1.819);
  assert.equal(valuePercent(2,fairOdds(1.70)).toFixed(2),"9.95");
  assert.equal(valuePercent(1.819,1.819),0);
  assert.ok(valuePercent(1.8,1.819)<0);
  const prices = [fd(20.5,1.7),tp(20.5,2)];
  assert.equal(project(prices)[0].ev,null);
  assert.equal(feed(prices)[0].ev,(2/(1.7*1.07)-1)*100);
  prices[1].settlement = "regulation";
  assert.equal(feed(prices).length,0);
  assert.equal(project(prices,true)[0].ev,null);
});
test("8: no extrapolation or incoherent curves; model bounds and complement", () => {
  const curve = [fd(9.5,1.2,"over","milestone"),fd(14.5,1.6,"over","milestone"),fd(19.5,2.6,"over","milestone")];
  for (const x of [5.5,14,25.5]) assert.equal(estimate(curve,x,"over"),null);
  assert.equal(estimate(curve.slice(1),16.5,"under"),null);
  assert.equal(estimate([...curve,fd(24.5,1.2,"over","milestone")],16.5,"under"),null);
  const r = project([fd(18.5,1.7),tp(16.5,1.9),...curve],true)[1];
  assert.equal(r.relevant,false);
  assert.equal(r.fdOdds,null);
  assert.ok(r.model.low < r.fair && r.model.high > r.fair && r.ev != null);
  assert.ok(Math.abs(1/r.fair + 1/estimate(curve,16.5,"under").fair - 1)<1e-12);
});
test("10: link to each book, never to an arbitrary host or script", () => {
  const r = feed([fd(15,2),tp(14,2)])[0];
  assert.equal(r.fdUrl,"https://sportsbook.fanduel.com/g");
  assert.equal(r.tpUrl,"https://sports.tipico.de/g");
  assert.equal(feed([{...fd(15,2),page_url:"javascript:alert(1)"},tp(14,2)])[0].fdUrl,null);
});
test("13: selectable event types and allowlisted device endpoints", () => {
  for (const key of ["publication","movement","fdodds","identical","new","line","odds","alt","restored","favorite","watch"]) assert.ok(categories[key]);
  const sub = { endpoint:"https://fcm.googleapis.com/a",keys:{ p256dh:"a".repeat(87),auth:"c".repeat(22) } };
  assert.ok(validSubscription(sub));
  assert.ok(!validSubscription({...sub,endpoint:"https://127.0.0.1/"}));
});
test("14-15: internal / premium filters and manual distribution with mocked transport", async () => {
  const config = { P2_INTERNAL_BOT_TOKEN:"fake", P2_INTERNAL_CHAT_ID:"test", P2_INTERNAL_EVENTS:"movement,alt" };
  assert.deepEqual(telegramConfig("internal",config).events,["movement","alt"]);
  assert.equal(telegramConfig("premium",config),null);
  const text = message({type:"new",row:feed([fd(15,1.7),tp(15,2)])[0],at:new Date()}).text;
  assert.match(text,/9.95%/);
  assert.match(text,/sports.tipico.de/);
  process.env.P2_PREMIUM_BOT_TOKEN="mock";
  process.env.P2_PREMIUM_CHAT_ID="premium-test";
  await telegram("premium",text,{original:Buffer.from("original"),mime:"image/png",ext:"png",id:"id"},async (url,opts) => {
    assert.match(url,/sendDocument$/);
    assert.equal(opts.body.get("chat_id"),"premium-test");
    assert.equal(await opts.body.get("document").text(),"original");
    return {ok:true,json:async()=>({ok:true})};
  });
  delete process.env.P2_PREMIUM_BOT_TOKEN;
  delete process.env.P2_PREMIUM_CHAT_ID;
});
test("16-17: original phone photo and video container checks", () => {
  assert.ok(mediaMatches("video/mp4",Buffer.from("0000ftypmp42")));
  assert.ok(mediaMatches("image/png",Buffer.from("89504e470d0a1a0a","hex")));
  assert.ok(!mediaMatches("image/png",Buffer.from("not a picture")));
});

test("8: accept complete milestones next to a closed optional accordion, never an incomplete main", async () => {
  const {parseFanduelProps} = await import("../src/common/lines/fanduelProps.js");
  const section = (name, price, open=true) => '<li><div aria-label="'+name+'" role="button" aria-expanded="'+open+'"></div>' +
    '<div aria-label="'+price+'" role="button" aria-selected="false"></div></li>';
  const extra = section("Dylan Harper - Alt Points","",false)+section("20+ Points","Dylan Harper, +170");
  const parse = open => parseFanduelProps(section("Player Points","Dylan Harper, Over 17.5, -115 Odds",open)+extra,{skipClosedExtras:true});
  assert.deepEqual(parse(true).rows.map(r=>r.source),["main","milestone"]);
  assert.ok(parse(false).incomplete);
});
