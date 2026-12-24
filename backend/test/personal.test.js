import assert from "node:assert/strict";
import test from "node:test";
import { project } from "../src/projects/tipico-phase-2/compare.js";
import { deliveryFor, personalize, rulesFrom, favoriteRows } from "../src/projects/tipico-phase-2/personal.js";
import { defaults, priceRow, fairOdds } from "../../shared/marketRules.mjs";
import { timeline } from "../src/projects/tipico-phase-2/history.js";

const quote=(book,line,odds,side="over",source="main")=>({
  book,game_id:book,market:"points",player_name:"Test Player",player_key:"testplayer",teams_key:"a-b",
  game_name:"Team A @ Team B",last_seen_at:new Date(),source,line,side,odds
});
const fd=(...a)=>quote("fanduel",...a), tp=(...a)=>quote("tipico",...a);
const paired=price=>project([fd(12.5,1.7),tp(12.5,price)],true)[0];

test("identical lines: positive full-precision value, inclusive configurable minimum, no ceiling",()=>{
  assert.equal(paired(1.8).relevant,false);
  assert.equal(paired(1.819).relevant,false);
  assert.equal(paired(1.85).relevant,false);
  assert.equal(paired(1.819*1.02).relevant,true);
  assert.equal(paired(1.819*1.0199999).relevant,false);
  assert.equal(paired(9).relevant,true);
  assert.equal(paired(2).value.toFixed(2),"9.95");
  assert.equal(fairOdds(1.81,true,15),1.81);
  const raw = paired(1.85);
  assert.ok(priceRow(raw,{minimum:1,margin:7}).relevant);
  assert.ok(priceRow(raw,{minimum:2,margin:5}).relevant);
  assert.equal(raw.fdOdds,1.7);
  assert.deepEqual(rulesFrom({minimum:200,margin:0}),{minimum:200,margin:0});
  for (const invalid of [null,-1,NaN,Infinity,"1"]) assert.throws(()=>rulesFrom({minimum:invalid,margin:7}));
});

test("no ALT: keep only directional main including low prices; actual ALT suppresses main even when below threshold",()=>{
  const base=[fd(27.5,1.8),fd(27.5,1.8,"under"),tp(29.5,1.5),tp(29.5,1.4,"under")];
  const feed=items=>personalize(project(items),defaults).filter(r=>r.relevant);
  assert.deepEqual(feed(base).map(r=>r.side),["under"]);
  assert.equal(feed(base)[0].value,null);
  assert.equal(feed([...base,fd(29.5,1.5,"under","alt")]).length,0);
  const offered=feed([...base,fd(29.5,1.2,"under","alt")]);
  assert.equal(offered.length,1);
  assert.deepEqual([offered[0].reference,offered[0].fdLine,offered[0].side],[27.5,29.5,"under"]);
  assert.ok(offered[0].value>2);
  assert.equal(offered[0].ev,null);
  assert.equal(feed([fd(15.5,1.5),tp(14.5,1.5)])[0].side,"over");
});

test("pricing is shared by alerts, premium, individual filters and threshold crossings",()=>{
  const prior=paired(1.85), row=paired(2);
  const event={type:"odds",row,prior};
  assert.equal(deliveryFor(event,["identical"]).type,"identical");
  assert.equal(deliveryFor(event,["new"]).type,"new");
  assert.equal(deliveryFor(event,["odds"],{rules:{margin:7,minimum:12}},true),null);
  assert.equal(deliveryFor(event,["odds"],{rules:{margin:5,minimum:12}},true).row.margin,5);
  assert.equal(deliveryFor({...event,row:prior},["new","odds","identical"]),null);
  assert.equal(deliveryFor(event,["odds"],{hidden:true}),null);
  const profile={favorite:{bet:row.bet,threshold:5},rules:{minimum:40,margin:7}};
  assert.equal(deliveryFor(event,["favorite"],profile).type,"favorite");
  assert.equal(deliveryFor({...event,prior:paired(1.99)},["favorite"],profile),null);
  assert.equal(deliveryFor(event,["favorite"],profile,true),null);
  assert.equal(deliveryFor({type:"fdodds",row:{playerKey:"x"}},["watch"],{watch:true}).type,"watch");
  assert.equal(deliveryFor({type:"fdodds",row:{playerKey:"x"}},["watch"]),null);
});

test("a favorite stays pinned to the original Tipico selection through line moves",()=>{
  const saved=paired(1.8), favorite={snapshot:saved,bet:saved.bet};
  const other=project([fd(12.5,1.8),tp(11.5,2)])[0];
  const [gone]=favoriteRows([favorite],[other]);
  assert.equal(gone.current,null);
  assert.equal(gone.movedTo,11.5);
  const [back]=favoriteRows([favorite],[paired(2)]);
  assert.equal(back.current.value.toFixed(2),"9.95");
  assert.equal(back.snapshot.tpOdds,1.8);
});

test("chronological odds observations preserve the unmodified side and a return to opening",()=>{
  const moves=[{changedAt:1,fdLine:10.5,over:1.8,under:2},{changedAt:4,fdLine:11.5,over:1.91,under:1.91},
    {changedAt:5,fdLine:10.5,over:1.8,under:2}];
  const data=timeline(moves,[{at:2,side:"over",line:10.5,odds:1.85},{at:3,side:"under",line:10.5,odds:1.96}]);
  assert.deepEqual(data.map(m=>m.type),["publication","fdodds","fdodds","movement","movement"]);
  assert.deepEqual([data[1].oldOver,data[1].over,data[1].under,data[2].oldUnder,data[2].under],[1.8,1.85,2,2,1.96]);
});
