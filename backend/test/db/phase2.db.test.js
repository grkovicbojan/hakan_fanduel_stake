import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createHash } from "node:crypto";
import { chunkBytes, maxMediaBytes } from "../../../shared/media.mjs";
import { pool } from "../../src/common/db/pool.js";
import { env } from "../../src/common/config/env.js";
import { ensureLineSchema, ingestPage } from "../../src/common/lines/store.js";
import { Monitor } from "../../src/projects/tipico-phase-2/monitor.js";
import { phase2Router } from "../../src/projects/tipico-phase-2/router.js";
import { EventEmitter } from "node:events";
import { dispatch } from "../../src/projects/tipico-phase-2/notify.js";

if (!env.dbName.endsWith("_test")) throw Error("Test database required");
// Never send messages to configured Telegram groups from the test suite.
delete process.env.P2_INTERNAL_BOT_TOKEN;
delete process.env.P2_PREMIUM_BOT_TOKEN;
const sent = [];
const monitor = new Monitor(e => sent.push(e));
let server, base;
let clock = Date.now() - 100000;
const startTime = new Date(Date.now() + 3600000);
const price = (line, odds, source="main", side="over") => ({
  line,odds,side,market:"points",playerName:"Dylan Harper",playerKey:"dylanharper",section:source,source
});
const main = (x, odds=1.7) => [price(x,odds),price(x,1.8,"main","under")];
const curve = [price(9.5,1.25,"milestone"),price(14.5,1.6,"milestone"),price(19.5,2.3,"milestone")];
const post = async (book, rows, opts={}) => {
  await ingestPage({book,gameId:book,teamsKey:"a-b",gameName:"A @ B",pageUrl:"https://sportsbook.fanduel.com/g",
    startTime,at:new Date(clock+=1000),sections:[...new Set(rows.map(r => r.section))],rows,...opts});
  await monitor.queue;
};
function call(path,body,user="first",phone=false) {
  return fetch(base+path,{method:body ? "POST":"GET",headers:{
    "x-test-user":user,"content-type":"application/json",
    "x-phase-2":"1","user-agent":phone ? "iPhone":"Desktop"
  },body:body && JSON.stringify(body)});
}
const json = async (path,body,user) => {
  const response = await call(path,body,user);
  assert.equal(response.status,200,path);
  return response.json();
};
const feed = async user => (await json("/board",null,user)).rows.filter(r=>r.relevant);
before(async () => {
  await ensureLineSchema();
  await pool.query("CREATE TABLE IF NOT EXISTS match_website_infos(name text,url text,start_time timestamptz)");
  await pool.query("ALTER TABLE match_website_infos ADD COLUMN IF NOT EXISTS timestamp timestamptz");
  await pool.query("TRUNCATE match_website_infos,line_games,line_odds,line_odds_history,line_mainline_history");
  await pool.query("ALTER TABLE match_website_infos ADD COLUMN IF NOT EXISTS website text, ALTER COLUMN timestamp SET DEFAULT now()");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS test_fixture_urls ON match_website_infos(website,url)");
  await monitor.start();
  await pool.query("TRUNCATE p2_games,p2_hidden,p2_results,p2_media_chunks,p2_media,p2_estimates,p2_push");
  const app=express().use(express.json({limit:"2mb"})).use((req,res,next) => {
    const name=req.get("x-test-user");
    if (name) req.user={name,isAdmin:name==="owner",pages:["fanduel-tipico-phase-2"]};
    next();
  }).use(phase2Router(monitor, new EventEmitter()));
  server=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening", resolve));
  base="http://127.0.0.1:"+server.address().port;
});
after(async () => { server?.close(); await monitor.stop(); await pool.end(); });

test("Model Comparison requires Phase 2 access and only administrators can force a rebuild", async () => {
  assert.equal((await call("/model-comparison",null,"")).status,403);
  assert.equal((await call("/model-comparison",{},"first")).status,403);
});

test("12: independent FanDuel movement alerts on every step including a return, without Tipico", async () => {
  for (const x of [14.5,15.5,18.5,24.5,22.5,14.5]) await post("fanduel",main(x));
  assert.equal(sent[0].type,"publication");
  assert.deepEqual(sent.filter(e=>e.type==="movement").map(e=>[e.type,e.row.lineDiff]),[1,3,6,-2,-8].map(n=>["movement",n]));
  assert.equal(sent[1].row.over,1.7);
  assert.equal(sent[1].row.under,1.8);
  const board = await json("/board");
  assert.equal(board.moves.length,5);
  assert.equal(board.rows.length,2);
  assert.deepEqual(board.moves.map(m=>m.fdLine),[14.5,22.5,24.5,18.5,15.5]);
  assert.deepEqual((await json("/history?game=fanduel&player=dylanharper")).moves.map(m=>m.fdLine),
    [14.5,15.5,18.5,24.5,22.5,14.5]);
});
test("1,3,7,8: first seen, replacement of estimate with actual ALT, main unchanged, accuracy retained",async () => {
  await post("fanduel",[...main(15.5),...curve]);
  await post("tipico",main(14.5,2));
  assert.equal((await call("/settlement",{confirmed:true})).status,403);
  await json("/settlement",{confirmed:true},"owner");
  const before = await feed();
  assert.equal(before.length,1);
  const forecast=before[0].estimate;
  assert.ok(forecast.value != null && before[0].ev === null);
  const predictionAt = (await pool.query("SELECT first_at FROM p2_results WHERE data->>'kind'='alt' AND active")).rows[0].first_at;
  await post("fanduel",[...main(15.5),...curve,price(14.5,1.7,"alt")]);
  const both = await feed();
  assert.equal(both.length,1);
  const actual=both.find(r=>r.kind==="alt");
  assert.equal(actual.ev.toFixed(2),"9.95");
  assert.equal(actual.firstAt,predictionAt.toISOString());
  assert.ok(actual.changedAt>predictionAt.toISOString());
  assert.equal(actual.model,null);
  assert.equal(sent.filter(e=>e.row.side==="over").at(-1).type,"alt");
  assert.equal(actual.reference,15.5);
  assert.ok((await json("/board")).rows.some(r=>r.superseded && !r.relevant && r.ev===null));
  const h=await json("/history?game=fanduel&player=dylanharper");
  assert.deepEqual(h.prices.map(p => [p.source,p.line,p.over,p.under]),
    [["main",15.5,1.7,1.8],["alt",14.5,1.7,null]]);
  assert.deepEqual((await json("/history?game=other&player=dylanharper")).prices,[]);
  const resolved=h.estimates.find(e=>e.prediction.side==="over");
  assert.equal(resolved.actual_odds,1.7);
  assert.equal(resolved.actual_fair,1.7*1.07);
  assert.ok(resolved.resolved_at>resolved.predicted_at);
  assert.deepEqual(resolved.prediction.inputs.main,[15.5,1.7,1.8]);
  assert.equal(resolved.prediction.inputs.milestones.length,3);
  const archive=await json("/estimates?q=Harper");
  assert.ok(archive.some(r=>r.prediction.side==="over" && r.actual_odds===1.7));
  assert.equal(resolved.prediction.model.method,"main-milestone-logit-v2");
});
test("9: hide per account, restore manually, auto-restore on either book and reject stale requests",async () => {
  await post("fanduel",main(15.5));
  const row=(await feed()).find(r=>r.kind==="main");
  const hide = {...row,hidden:true};
  await json("/hide",hide);
  assert.equal((await feed()).find(r=>r.key===row.key).hidden,true);
  assert.equal((await feed("second")).find(r=>r.key===row.key).hidden,false);
  await json("/hide",{...row,hidden:false});
  await json("/hide",hide);
  await post("tipico",main(14.5,2.08));
  const updated=(await feed()).find(r=>r.key===row.key);
  assert.equal(updated.hidden,false);
  assert.equal(updated.firstAt,row.firstAt);
  assert.ok(updated.changedAt>row.changedAt);
  assert.ok(sent.some(e=>e.type==="restored" && e.account==="first"));
  assert.equal((await call("/hide",hide)).status,409);
  await json("/hide",{...updated,hidden:true});
  await post("fanduel",main(16.5));
  assert.equal((await feed()).find(r=>r.key===row.key).hidden,false);
  assert.ok(sent.some(e=>e.type==="line"));
});
test("13: real subscription store, mocked transport, category and account isolation",async () => {
  const subscription = {endpoint:"https://fcm.googleapis.com/test",keys:{auth:"a".repeat(22),p256dh:"a".repeat(87)}};
  await json("/push",{subscription,selected:["movement"]});
  const deliveries=[];
  const send=async (sub,payload)=>deliveries.push(JSON.parse(payload));
  const event=sent.find(e=>e.type==="movement");
  const allow = async () => new Set([subscription.endpoint]);
  await dispatch(event,monitor.keys,send,allow);
  await dispatch(event,monitor.keys,send,async () => new Set());
  await dispatch({...event,type:"new"},monitor.keys,send,allow);
  await dispatch({...event,account:"other"},monitor.keys,send,allow);
  assert.equal(deliveries.length,1);
  assert.match(deliveries[0].body,/14.5 → 15.5/);
  await json("/push",{subscription,selected:[]});
  assert.equal((await json("/push/status",{endpoint:subscription.endpoint})).selected.length,0);
});
test("16-18: private phone originals only, byte for byte, no placement endpoint",async () => {
  const row=(await feed())[0];
  for (const [mime,bytes] of [["image/png",Buffer.from("89504e470d0a1a0a0000","hex")],["video/mp4",Buffer.from("0000ftypmp42")]]) {
    const meta={key:row.key,changedAt:row.changedAt,confirmed:true,mime,scene:"Open bet slip",size:bytes.length,capturedAt:new Date()};
    assert.equal((await call("/media",meta)).status,403);
    const {id}=await (await call("/media",meta,"first",true)).json();
    for (const offset of [0,5]) {
      const response=await call("/media/"+id+"/chunk",{offset,bytes:bytes.subarray(offset,offset===0?5:undefined).toString("base64")},"first",true);
      assert.equal(response.status,200);
    }
    assert.deepEqual(Buffer.from(await (await call("/media/"+id)).arrayBuffer()),bytes);
    assert.equal((await call("/media/"+id,null,"second")).status,404);
    assert.equal((await call("/media/"+id+"/share",{confirmed:true})).status,403);
  }
  assert.equal((await json("/media")).length,2);
  assert.equal((await call("/place-bet",{})).status,404);
  assert.equal((await fetch(base+"/board")).status,403);
});
test("evidence: enforce 500 MiB, binary chunk offsets, retries, privacy and legacy files", async () => {
  const row = (await feed())[0];
  const meta = { key:row.key, changedAt:row.changedAt, confirmed:true, scene:"Game",
    mime:"video/mp4", capturedAt:new Date(), size:maxMediaBytes };
  const begin = async size => {
    const res = await call("/media", { ...meta,size }, "first", true);
    assert.equal(res.status,200);
    return (await res.json()).id;
  };
  const raw = (id,offset,body,user="first") => fetch(base+"/media/"+id+"/chunk?offset="+offset,{
    method:"POST", body, headers:{"x-test-user":user,"x-phase-2":"1","user-agent":"iPhone","content-type":"application/octet-stream"}
  });
  assert.equal(maxMediaBytes,524288000);
  assert.equal((await call("/media",{...meta,size:maxMediaBytes+1},"first",true)).status,413);
  const large = await begin(maxMediaBytes);
  assert.equal((await raw(large,0,Buffer.alloc(chunkBytes+1))).status,413);
  assert.equal((await raw(large,0,Buffer.alloc(chunkBytes))).status,200);
  assert.equal((await call("/media/"+large)).status,404);

  const bytes = Buffer.from("0000ftypmp42example");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const id = await begin(bytes.length);
  const start = bytes.subarray(0,6);
  assert.equal((await raw(id,0,start,"other")).status,404);
  assert.equal((await raw(id,1,start)).status,409);
  assert.equal((await raw(id,0,start)).status,200);
  assert.equal((await raw(id,0,start)).status,200);
  assert.equal((await raw(id,0,Buffer.from("wrong!"))).status,409);
  assert.equal((await raw(id,6,bytes)).status,413);
  const end = bytes.subarray(6);
  for (const res of await Promise.all([raw(id,6,end),raw(id,6,end)])) {
    assert.deepEqual(await res.json(),{offset:bytes.length,sha256:digest});
  }
  assert.equal((await pool.query("SELECT * FROM p2_media_chunks WHERE media_id=$1",[id])).rowCount,2);
  const original = await call("/media/"+id);
  assert.equal(Number(original.headers.get("content-length")),bytes.length);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()),bytes);
  assert.equal((await call("/media/"+id,null,"other")).status,404);
  assert.equal((await raw(id,6,Buffer.from("replacement"))).status,409);
  const legacy = await begin(bytes.length);
  await pool.query("UPDATE p2_media SET original=$1,sha256=$2 WHERE id=$3",[bytes,digest,legacy]);
  assert.deepEqual(Buffer.from(await (await call("/media/"+legacy)).arrayBuffer()),bytes);
  const partial = await begin(bytes.length);
  await pool.query("UPDATE p2_media SET original=$1 WHERE id=$2",[start,partial]);
  assert.equal((await (await raw(partial,6,end)).json()).sha256,digest);
  assert.deepEqual(Buffer.from(await (await call("/media/"+partial)).arrayBuffer()),bytes);
  const bad = await begin(8);
  assert.equal((await raw(bad,0,Buffer.from("bad data"))).status,400);
  assert.equal((await pool.query("SELECT 1 FROM p2_media_chunks WHERE media_id=$1",[bad])).rowCount,0);
  await pool.query("UPDATE p2_media SET created_at=now()-interval '2 days' WHERE id=$1",[large]);
  await begin(8);
  assert.equal((await pool.query("SELECT 1 FROM p2_media_chunks WHERE media_id=$1",[large])).rowCount,0);
});

test("11: actual live marker stops both sides and alerts but preserves pre-match history",async () => {
  const old=(await json("/history?game=fanduel&player=dylanharper")).moves;
  const before=sent.length;
  await post("fanduel",main(17.5),{live:true});
  await post("fanduel",main(18.5));
  await post("tipico",main(16.5));
  const board=await json("/board");
  assert.equal(board.rows.length,0);
  assert.equal(board.moves.length,0);
  assert.deepEqual((await json("/history?game=fanduel&player=dylanharper")).prices,[]);
  assert.equal(sent.length,before);
  assert.deepEqual((await json("/history?game=fanduel&player=dylanharper")).moves,old);
  const archive=await json("/history");
  assert.equal(archive[0].fdLine,16.5);
  const page=await json("/history?limit=1&q=hArPeR");
  assert.deepEqual(page.items,[archive[0]]);
  assert.equal(page.total,archive.filter(r=>r.player.toLowerCase().includes("harper")).length);
  assert.deepEqual(await json("/history?limit=40&q=%25"),{items:[],total:0});
});

test("11: distinguish synthetic timestamps from real published tip-off; do not cross rematches",async () => {
  const pageUrl="https://sportsbook.fanduel.com/basketball/nba/team-@-other-222";
  await pool.query("INSERT INTO match_website_infos(name,url,start_time,timestamp) VALUES ('c-d',$1,now(),now())",[pageUrl]);
  const game={pageUrl,gameId:"222",teamsKey:"c-d",startTime:null};
  await post("fanduel",main(15.5),game);
  assert.ok((await json("/board")).rows.some(r=>r.fdGame==="222"));
  await pool.query("UPDATE match_website_infos SET start_time=now()-interval '30 seconds' WHERE url=$1",[pageUrl]);
  await monitor.refresh();
  assert.ok(!(await json("/board")).rows.some(r=>r.fdGame==="222"));
  const n=sent.length;
  await post("fanduel",main(14.5),game);
  assert.equal(sent.length,n);
});

test("FanDuel schedule corrections reach active comparisons without a price alert", async () => {
  const { extractFanduelSportbookMatches } = await import("../../src/projects/sportsbook/extractors/fanduel.js");
  const { replaceMatchWebsiteInfos } = await import("../../src/projects/sportsbook/db/matchWebsiteRepo.js");
  const website = "https://sportsbook.fanduel.com/navigation/nba";
  const url = "https://sportsbook.fanduel.com/basketball/nba/spurs-@-knicks-333";
  const wrong = new Date(Date.now() + 3600000).toISOString();
  const right = new Date(Date.now() + 37 * 3600000).toISOString();
  const publish = async time => {
    const link = `<a href="${url}">Game</a>`;
    const html = `<ul><li><a href="/basketball/nba/bulls-@-heat-332">Earlier</a><time datetime="${wrong}"></time></li>
      <li>${link}${"x".repeat(7100)}${time ? '<time datetime="' + time + '"></time>' : ''}${link}</li></ul>`;
    const fixtures = extractFanduelSportbookMatches(html, website);
    await replaceMatchWebsiteInfos(website, fixtures.map(m => ({
      name: m.matchName, url: m.matchUrl, startTime: m.startTime
    })));
    await monitor.refresh();
  };
  const getRow = async () => (await json("/board")).rows.find(r => r.fdGame === "333" && r.side === "over");
  await publish(wrong);
  await post("fanduel", main(13.5), { pageUrl: url, gameId: "333", teamsKey: "knicks-spurs", startTime: null });
  const original = await getRow();
  assert.equal(original.start, wrong);
  const n = sent.length;
  let refreshed = false;
  monitor.changes.once("change", () => { refreshed = true; });
  await publish(right);
  const updated = await getRow();
  assert.equal(updated.start, right);
  assert.equal(updated.changedAt, original.changedAt);
  assert.equal(updated.firstAt, original.firstAt);
  assert.equal(refreshed, true);
  assert.equal(monitor.games.get("333").starts.toISOString(), right);
  await publish(null);
  assert.equal((await getRow()).start, right);
  assert.equal((await pool.query("SELECT start_time FROM match_website_infos WHERE url=$1", [url])).rows[0].start_time.toISOString(), right);
  assert.equal(sent.length, n);
});

test("isolated rules, below-minimum favorites, watches and odds-only history", async () => {
  const fixture = {teamsKey:"personal",startTime};
  const fd = { ...fixture,gameId:"f010",pageUrl:"https://sportsbook.fanduel.com/basketball/nba/a-@-b-010" };
  const tp = { ...fixture,gameId:"t010",pageUrl:"https://sports.tipico.de/event/010" };
  const first = await json("/board");
  assert.deepEqual(first.rules,{margin:7,minimum:2});
  await post("fanduel",main(10.5),fd);
  await json("/watch",{action:"add",playerKey:"dylanharper"});
  await json("/watch",{action:"settings",playerKey:"dylanharper",alerts:true});
  assert.equal((await json("/board")).watch[0].alerts,true);
  assert.deepEqual((await json("/board",null,"second")).watch,[]);
  await post("fanduel",main(10.5,1.71),fd);
  await post("fanduel",main(10.5,1.70),fd);
  const history=await json("/history?game=f010&player=dylanharper");
  assert.equal(history.moves.length,1);
  const full=await json('/line-history?game=f010&player=dylanharper&market=points');
  assert.equal(full.player,'Dylan Harper');
  assert.deepEqual(full.timeline.map(o=>o.over),[1.7,1.71,1.7]);
  assert.equal((await call('/line-history?game=f010&player=another')).status,404);
  assert.equal((await call('/line-history?player=dylanharper')).status,400);
  assert.equal((await call('/line-history?game=f010&player=dylanharper&market=bonus')).status,400);
  assert.deepEqual(history.timeline.map(o=>[o.oldOver ?? null,o.over,o.under]),[[null,1.7,1.8],[1.7,1.71,1.8],[1.71,1.7,1.8]]);
  const latest=(await json("/board")).activity.find(m=>m.fdGame==="f010");
  assert.deepEqual([latest.type,latest.oldOver,latest.over,latest.oldUnder],["fdodds",1.71,1.7,1.8]);
  await post("tipico",main(10.5,1.85),tp);
  const item = body => body.rows.find(r=>r.fdGame==="f010" && r.side==="over");
  const row = item(await json("/board"));
  assert.equal(row.relevant,false);
  await json("/favorites",{action:"add",key:row.key,changedAt:row.changedAt});
  await json("/favorites",{action:"settings",bet:row.bet,alerts:true,threshold:5});
  const before=(await json("/board")).favorites[0];
  assert.equal(before.snapshot.value,row.value);
  assert.equal(before.current.relevant,false);
  assert.equal((await json("/board",null,"second")).favorites.length,0);
  await json("/preferences",{margin:5,minimum:1});
  assert.equal(item(await json("/board")).relevant,true);
  assert.equal(item(await json("/board",null,"second")).relevant,false);
  await post("tipico",main(10.5,2),tp);
  const updated=(await json("/board")).favorites[0];
  assert.equal(updated.current.value,(2/(1.7*1.05)-1)*100);
  assert.equal(updated.snapshot.value,row.value);
  assert.equal(updated.threshold,5);
  await post("tipico",main(9.5,2),tp);
  const moved=(await json("/board")).favorites[0];
  assert.equal(moved.current,null);
  assert.equal(moved.movedTo,9.5);
  await json("/favorites",{action:"remove",bet:row.bet});
  await json("/watch",{action:"remove",playerKey:"dylanharper"});
  assert.equal((await json("/board")).favorites.length,0);
  assert.equal((await call("/preferences",{margin:-1,minimum:2})).status,400);
});

test("observed live blocks ingest and price history even after a delayed start",async()=>{
  const {ingestFanduelScrape}=await import("../../src/common/lines/collect.js");
  const url="https://sportsbook.fanduel.com/basketball/nba/one-@-two-89099";
  const markup='<li><div aria-label="Player Points" role="button" aria-expanded="true"></div>' +
    '<div aria-label="David Price, Over 11.5, -110 Odds" role="button" aria-selected="false"></div></li>';
  await pool.query("INSERT INTO line_scans(book,game_id,attempted_at,state,scheduled) VALUES('fanduel','89099',now(),'waiting',now()-interval '2 minutes')");
  assert.ok((await ingestFanduelScrape(url,markup)).skipped);
  await ingestFanduelScrape(url,'<ul data-phase2-pregame="true">'+markup+'</ul>');
  await monitor.queue;
  assert.ok((await json("/board")).rows.some(r=>r.fdGame==="89099" && r.delayed));
  await ingestFanduelScrape(url,'<span data-phase2-live="true"></span>');
  await monitor.queue;
  assert.ok((await ingestFanduelScrape(url,markup.replace("11.5","12.5"))).skipped);
  assert.equal((await pool.query("SELECT * FROM line_odds_history WHERE game_id='89099'")).rowCount,1);
  assert.equal((await json("/board")).rows.some(r=>r.fdGame==="89099"),false);
  assert.equal((await json("/history?game=89099&player=davidprice")).timeline.length,1);
});

test("FanDuel discovery schedules every independent NBA game, not just cross-book pairs",async()=>{
  const {sportsbookIngest}=await import("../../src/projects/sportsbook/scheduler.js");
  const {TaskQueue}=await import("../../src/projects/sportsbook/orchestrator/taskQueue.js");
  const queue=new TaskQueue();
  const collect=sportsbookIngest(queue);
  const url="https://sportsbook.fanduel.com/navigation/nba";
  const future=new Date(Date.now()+3600000).toISOString();
  const past=new Date(Date.now()-3600000).toISOString();
  const href=id=>"https://sportsbook.fanduel.com/basketball/nba/team-@-away-"+id;
  const item=(id,date)=>`<li><a href="${href(id)}">Open</a><time datetime="${date}"></time></li>`;
  const list=item(190,future)+item(191,future)+item(192,past);
  assert.deepEqual(await collect("M",url,list),[href(190),href(191)]);
  assert.equal(queue.pop().fixtures.length,2);
  await pool.query("UPDATE line_scans SET live_at=now() WHERE book='fanduel' AND game_id='190'");
  assert.deepEqual(await collect("M",url,list),[href(191)]);
});

test("market history for each side includes the prior quote; selected ALT alerts only",async()=>{
  const fixture={pageUrl:"https://sportsbook.fanduel.com/basketball/nba/b-@-c-921",gameId:"921",teamsKey:"b-c"};
  await post("fanduel",[...main(18.5),...curve,price(14.5,1.7,"alt"),price(14.5,2.1,"alt","under")],fixture);
  await json("/watch",{action:"add",playerKey:"dylanharper"});
  await json("/watch",{action:"settings",playerKey:"dylanharper",alerts:true,markets:["alt"]});
  await post("fanduel",[...main(18.5),...curve,price(14.5,1.8,"alt"),price(14.5,2.1,"alt","under")],fixture);
  const changes=await json("/market-history?game=921&player=dylanharper");
  assert.equal(changes.length,6);
  const change=changes.find(r=>r.event==="change");
  assert.deepEqual([change.previous,change.odds,change.source,change.side],[1.7,1.8,"alt","over"]);
  assert.equal(sent.at(-1).type,"watchMarket");
  assert.equal(sent.at(-1).row.details[0].kind,"alt");
  assert.equal((await call("/watch",{action:"settings",playerKey:"dylanharper",alerts:true,markets:["undef"]})).status,400);
  await json("/watch",{action:"remove",playerKey:"dylanharper"});
});

test("a confirmed score change closes both books, never revives them, and does not refresh a quote",async()=>{
  const {applyStatus}=await import("../../src/common/lines/gameClock.js");
  const {checkGame}=await import("../../src/common/lines/scans.js");
  const at=new Date();
  const games=["tipico","fanduel"].map(book=>({book,game_id:"score-"+book}));
  await applyStatus(games,{state:"pre"},at,monitor);
  for(const g of games){
    await pool.query("UPDATE line_scans SET scheduled=now()-interval '2 minutes' WHERE game_id=$1",[g.game_id]);
    assert.equal(await checkGame(g.book,g.game_id,"",at),true);
    assert.equal(await checkGame(g.book,g.game_id,"",new Date(+at+46000)),false);
  }
  await applyStatus(games,{state:"closed"},at,monitor);
  await applyStatus(games,{state:"pre"},new Date(+at+5000),monitor);
  for(const g of games)assert.equal(await checkGame(g.book,g.game_id,'data-phase2-pregame="true"',new Date()),false);
  const stored=(await pool.query("SELECT live_at,success_at FROM line_scans WHERE game_id LIKE 'score-%'")).rows;
  assert.ok(stored.length===2 && stored.every(r=>r.live_at && !r.success_at));
});

function valueClock(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  return async (ms=1000)=>{
    t.mock.timers.tick(ms);
    await monitor.queue;
  };
}

test('A milestone-only update can alert before ALT; the last accepted Value survives repricing and push is independent',async t=>{
  const settle=valueClock(t);
  const {valueAlertFor,valueMessage}=await import('../../src/projects/tipico-phase-2/valueAlerts.js');
  const {defaults}=await import('../../../shared/marketRules.mjs');
  const game={teamsKey:'early-game',gameId:'early-fd'};
  const tipico={...game,gameId:'early-tp'};
  const values=[];
  const ordinary=sent.length;
  let first,last;
  monitor.notifyValues=(changes,expired)=>{
    for (const change of changes) {
      if (change.row.fdGame!==game.gameId) continue;
      const alert=valueAlertFor(change,defaults,last);
      if (alert && !expired(alert.row)) {
        last=alert.row.value;
        first ??= ()=>expired(alert.row);
        values.push(valueMessage(alert).snapshot);
      }
    }
  };
  t.after(()=>{monitor.notifyValues=undefined;});
  await monitor.refresh(true);
  const samples = odds=>[curve[0],price(14.5,odds,'milestone'),curve[2]];
  await post('tipico',[price(14.5,2)],tipico);
  await post('fanduel',samples(1.9),game);
  await settle();
  assert.equal(values.length,0);
  await post('fanduel',samples(1.6),game);
  assert.ok(sent.slice(ordinary).some(e=>e.type==='forecast' && e.row.fdGame===game.gameId));
  assert.equal(values.length,0);
  await settle();
  assert.equal(values.length,1);
  assert.match(values[0],/Milestone estimate/);
  assert.match(values[0],/15\+ @ 1\.6000/);
  assert.equal(first(),false);
  await post('fanduel',samples(1.61),game);
  await post('fanduel',[...main(15.5),...samples(1.61)],game);
  await settle();
  assert.equal(values.length,1);
  await post('fanduel',[...main(15.5),...samples(1.9)],game);
  await settle();
  assert.equal(first(),true);
  assert.equal(values.length,1);
  await post('fanduel',[...main(15.5),...samples(1.6)],game);
  await settle();
  assert.equal(values.length,1);
  await post('fanduel',[...main(15.5),...samples(1.6),price(14.5,2,'alt')],game);
  await settle();
  assert.equal(values.length,1);
  await post('fanduel',[...main(15.5),...samples(1.6),price(14.5,1.7,'alt')],game);
  await settle();
  assert.equal(values.length,1);
  await post('tipico',[price(14.5,2.25)],tipico);
  await settle();
  assert.equal(values.length,2);
  assert.match(values[1],/FanDuel ALT Over 14\.5 @ 1\.7000/);
  assert.doesNotMatch(values[1],/Milestone estimate/);
  await monitor.refresh(true);
  await monitor.refresh();
  await settle();
  assert.equal(values.length,2);
  assert.ok(sent.slice(ordinary).some(e=>e.type==='publication' && e.row.fdGame===game.gameId));
  assert.equal(sent.slice(ordinary).some(e=>e.type==='value'),false);
  await post('tipico',[price(14.5,2.5)],tipico);
  await settle(500);
  await post('fanduel',main(16.5),{...game,live:true});
  await post('tipico',[price(14.5,3)],tipico);
  await settle();
  assert.equal(values.length,2);
});

test("Player visibility is private, survives new prices and ALT replacement, and restores both sides in one action",async()=>{
  const fixture={teamsKey:"visibility-test",gameId:"visibility-fd"};
  const tp={...fixture,gameId:"visibility-tp"};
  await post("fanduel",[...main(15.5),...curve],fixture);
  await post("tipico",main(14.5,2),tp);
  const listed=async user=>(await json("/board",null,user)).rows.filter(r=>r.fdGame===fixture.gameId);
  assert.ok((await listed("first")).length>=2);
  const body={hidden:true,playerKey:"dylanharper"};
  await json("/player-visibility",body);
  assert.equal((await listed("first")).length,0);
  assert.ok((await listed("second")).length>=2);
  await post("fanduel",[...main(16.5),...curve,price(14.5,1.70,"alt")],fixture);
  assert.equal((await listed("first")).length,0);
  assert.equal((await json("/board")).hiddenPlayers.length,1);
  await json("/player-visibility",{...body,hidden:false});
  const restored=await listed("first");
  assert.ok(restored.some(r=>r.kind==="alt" && !r.model && r.mainDiff===-2));
  assert.deepEqual(restored.filter(r=>r.kind==="main").map(r=>r.side).sort(),["over","under"]);
});

test("Sengun 18:35: copied 21.5 odds on a new 20.5 line cannot create a false +4.94% alert",async t=>{
  const settle=valueClock(t);
  const fixture={teamsKey:"okc-hou",gameId:"36468731"};
  const name=r=>({...r,playerName:"Alperen Sengun",playerKey:"alperensengun"});
  const oldUnder=1+100/128;
  const nextUnder=1+100/102;
  const pair=(line,over,under,alt)=>[price(line,over),price(line,under,"main","under"),price(20.5,alt,"alt")].map(name);
  const {valueAlertFor}=await import("../../src/projects/tipico-phase-2/valueAlerts.js");
  const values=[];
  monitor.notifyValues=(changes,expired)=>{
    for (const e of changes) if (e.row.fdGame===fixture.gameId && !expired(e.row) &&
      valueAlertFor(e,{minimum:2,margin:7})) values.push(e.row);
  };
  t.after(()=>{monitor.notifyValues=undefined;});
  await post("fanduel",pair(21.5,2,oldUnder,1+100/130),fixture);
  await post("tipico",[price(20.5,1.7),price(20.5,2,"main","under")].map(name),{...fixture,gameId:"736736810"});
  const blocked={...fixture,quick:true};
  await post("fanduel",pair(20.5,2,oldUnder,1+100/130),blocked);
  await post("fanduel",pair(20.5,2,oldUnder,1+100/130),blocked);
  await settle();
  const current=async()=> (await json("/board")).rows.filter(r=>r.fdGame===fixture.gameId);
  assert.equal((await current()).length,0);
  await post("fanduel",pair(20.5,1.8,nextUnder,oldUnder),blocked);
  await settle();
  const under=(await current()).find(r=>r.side==="under" && r.kind==="main");
  assert.equal(under.fdOdds,nextUnder);
  assert.ok(under.value<0);
  assert.equal(under.relevant,false);
  assert.equal(values.some(r=>r.side==="under" && r.fdLine===20.5 && r.fdOdds===oldUnder),false);
  const h=await json("/history?game=36468731&player=alperensengun");
  assert.deepEqual(h.moves.map(r=>[r.fdLine,r.under]),[[21.5,oldUnder],[20.5,nextUnder]]);
});

test("estimate history: unchanged JSONB inputs do not rewrite results; retain changes and returns", async () => {
  const fd = { teamsKey:"history-replay", gameId:"history-fd" };
  const tp = { ...fd, gameId:"history-tp" };
  const selection = "history-fd:history-tp:dylanharper:alt:over";
  const history = async () => (await pool.query(
    "SELECT prediction FROM p2_estimates WHERE key=$1 ORDER BY id", [selection]
  )).rows.map(r=>r.prediction);
  const version = async () => (await pool.query(
    "SELECT xmin::text AS version FROM p2_results WHERE key=$1", [selection]
  )).rows[0].version;

  // The MAIN anchor is initially absent. JSON arrays store missing prices as null.
  await post("fanduel",curve,fd);
  await post("tipico",[price(14.5,1.90)],tp);
  const initial = await version();
  await monitor.refresh();
  await monitor.refresh(true);
  await post("fanduel",[...curve].reverse(),fd);
  assert.equal((await history()).length,1);
  assert.equal(await version(),initial);

  // The target is itself a milestone: the fair price stays the same when
  // the other samples or MAIN change. These are real input changes.
  const anchored = [...main(17.5),...curve];
  await post("fanduel",anchored,fd);
  const changed = [...anchored.slice(0,-1),price(19.5,2.5,"milestone")];
  await post("fanduel",changed,fd);
  await post("fanduel",changed,fd);
  await post("fanduel",anchored,fd);
  await post("tipico",[price(14.5,1.95)],tp);
  const last = await version();
  await monitor.refresh();
  const predictions = await history();
  assert.deepEqual(predictions.map(p=>[p.inputs.main[0],p.inputs.milestones.at(-1)[1],p.tpOdds]),[
    [null,2.3,1.90],[17.5,2.3,1.90],[17.5,2.5,1.90],[17.5,2.3,1.90],[17.5,2.3,1.95]
  ]);
  assert.equal(new Set(predictions.map(p=>p.fair)).size,1);
  assert.equal(await version(),last);
});

test("estimate history: player details and archive retain successive changes and returns", async () => {
  const fd = {teamsKey:"archive-test",gameId:"archive-fd"};
  const tp = {teamsKey:"archive-test",gameId:"archive-tp"};
  await post("fanduel",[...main(17.5),...curve],fd);
  for (const odds of [1.9,1.95,1.9]) await post("tipico",[price(14.5,odds)],tp);
  const details = await json("/history?game=archive-fd&player=dylanharper");
  const archive = await json("/estimates?q=Dylan%20Harper");
  const matching = items => items.filter(r=>r.prediction.fdGame===fd.gameId && r.prediction.side==="over");
  const rows = matching(details.estimates);
  assert.deepEqual(rows.map(r=>r.prediction.tpOdds),[1.9,1.95,1.9]);
  assert.deepEqual(matching(archive).map(r=>r.predicted_at),rows.map(r=>r.predicted_at).reverse());
});

test("Sengun 21:31: team pause blocks a transient +4.94% but a confirmed price can alert",async t=>{
  const settle=valueClock(t);
  const {valueAlertFor}=await import("../../src/projects/tipico-phase-2/valueAlerts.js");
  const fd={gameId:"team-pause",teamsKey:"team-pause",confirmShrink:true};
  const tp={gameId:"team-pause-tp",teamsKey:fd.teamsKey};
  const hero=r=>({...r,playerName:"Alperen Sengun",playerKey:"alperensengun"});
  const roster=Array.from({length:13},(_,i)=>main(i+2.5).map(r=>({...r,playerKey:"p"+i,playerName:"Other "+i})));
  const locked=roster.slice(0,7).flat().map(({section,playerKey,playerName,side})=>({section,playerKey,playerName,side}));
  const start=Date.now()-180000;
  const read=(ms,quote,paused,quick=false)=>post("fanduel",[
    hero(price(21.5,1.96)),hero(price(21.5,quote,"main","under")),
    ...roster.slice(paused?7:0).flat()
  ],{...fd,quick,at:new Date(start+ms),unavailable:paused?locked:[]});
  const ordinary=1+100/122,temporary=1+100/128;
  await read(0,ordinary,false);
  await post("tipico",[hero(price(21.5,2,"main","under"))],tp);
  const received=[];
  monitor.notifyValues=(changes,expired)=>{
    for(const e of changes)if(e.row.fdGame===fd.gameId && !expired(e.row)){
      const alert=valueAlertFor(e,{margin:7,minimum:2},3.6899774411859543);
      if(alert)received.push(alert.row.value.toFixed(2));
    }
  };
  t.after(()=>{monitor.notifyValues=undefined;});
  await monitor.refresh(true);
  await read(1000,temporary,true,true);
  await settle();
  const board=await json("/board");
  assert.equal(board.paused.filter(p=>p.fdGame===fd.gameId).length,7);
  assert.equal(new Set(board.rows.filter(r=>r.fdGame===fd.gameId).map(r=>r.playerKey)).size,7);
  await read(20786,ordinary,true,true);
  await settle();
  await read(62000,ordinary,true);
  await settle();
  assert.deepEqual(received,[]);
  await read(63000,ordinary,false);
  await settle();
  assert.equal((await json("/board")).paused.filter(p=>p.fdGame===fd.gameId).length,0);
  const history=await json("/history?game=team-pause&player=p0");
  assert.deepEqual(history.timeline.map(r=>r.type),["publication","suspended","resumed"]);
  await read(64000,temporary,true);
  await settle();
  await read(99000,temporary,true,true);
  await settle();
  assert.deepEqual(received,[]);
  await read(124000,temporary,true);
  await settle();
  await read(125000,temporary,true);
  await settle();
  assert.deepEqual(received,["4.94"]);
});
