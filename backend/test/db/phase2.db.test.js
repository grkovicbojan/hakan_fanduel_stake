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

test("12: independent FanDuel movement alerts on every step including a return, without Tipico", async () => {
  for (const x of [14.5,15.5,18.5,24.5,22.5,14.5]) await post("fanduel",main(x));
  assert.deepEqual(sent.map(e=>[e.type,e.row.lineDiff]),[1,3,6,-2,-8].map(n=>["movement",n]));
  assert.equal(sent[0].row.over,1.7);
  assert.equal(sent[0].row.under,1.8);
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
  assert.equal(before.length,2);
  const forecast=before.find(r=>r.model);
  assert.ok(forecast.ev != null && forecast.fdOdds === null);
  await post("fanduel",[...main(15.5),...curve,price(14.5,1.7,"alt")]);
  const both = await feed();
  assert.equal(both.length,2);
  const actual=both.find(r=>r.kind==="alt");
  assert.equal(actual.ev.toFixed(2),"9.95");
  assert.equal(actual.firstAt,forecast.firstAt);
  assert.ok(actual.changedAt>forecast.changedAt);
  assert.equal(actual.model,null);
  assert.equal(sent.at(-1).type,"alt");
  assert.equal(both.find(r=>r.kind==="main").ev,null);
  const h=await json("/history?game=fanduel&player=dylanharper");
  assert.deepEqual(h.prices.map(p => [p.source,p.line,p.over,p.under]),
    [["main",15.5,1.7,1.8],["alt",14.5,1.7,null]]);
  assert.deepEqual((await json("/history?game=other&player=dylanharper")).prices,[]);
  assert.equal(h.estimates[0].actual_odds,1.7);
  assert.equal(h.estimates[0].prediction.model.method,"milestone-logit-v1");
});
test("9: hide per account, restore manually, auto-restore on either book and reject stale requests",async () => {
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
  assert.equal((await json("/history"))[0].fdLine,16.5);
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
