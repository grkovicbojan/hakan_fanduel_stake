import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from '../../src/common/config/env.js';
import {pool} from '../../src/common/db/pool.js';
import {ensureLineSchema,ingestPage,activeLines} from '../../src/common/lines/store.js';
import {schema as phaseSchema} from '../../src/projects/tipico-phase-2/schema.js';
import {initStudy,study,bookNow,scanStudy,track} from '../../src/projects/performance/store.js';
import {report} from '../../src/projects/performance/report.js';
import {settleDue} from '../../src/projects/performance/settle.js';

if(!env.dbName.endsWith('_test'))throw Error('Use an isolated test database');
test('End-to-end study: auto, concurrent manual, fixed-line tracking, posted CLV, corrections and ROI',async t=>{
  await ensureLineSchema();await pool.query(phaseSchema);await initStudy();
  t.after(async()=>{
    await pool.query('TRUNCATE paper_ticks,paper_bets,paper_study');
    for (const table of ['line_odds','line_games','line_odds_history','line_mainline_history','line_scans','p2_games'])
      await pool.query("DELETE FROM "+table+" WHERE game_id IN ('perf-fanduel','perf-tipico')");
    await pool.end();
  });
  const start=new Date(Date.now()+3600000);
  const row=(name,line,odds,source='main',market='points')=>({market,line,side:'over',source,odds,
    playerKey:name.toLowerCase().replaceAll(' ',''),playerName:name,section:market==='points'?source:market+':'+source});
  let time=Date.now()-30000;
  const save=(book,rows)=>ingestPage({book,gameId:'perf-'+book,teamsKey:'away-home',gameName:'Away @ Home',
    pageUrl:'https://example.invalid',at:new Date(time+=500),startTime:start,rows,sections:[...new Set(rows.map(r=>r.section))]});
  await save('fanduel',[row('Alex One',15.5,1.8),row('Blair Two',14.5,1.95)]);
  await save('tipico',[row('Alex One',15.5,2),row('Blair Two',14.5,1.85)]);
  const current=async()=> (await bookNow(pool,(await study()).settings)).candidates.filter(c=>c.fdGame==='perf-fanduel');
  const [one,two]=await current();
  assert.ok(one.qualifies&&!two.qualifies);
  const pending=await scanStudy();
  assert.equal((await study()).total,0);
  await scanStudy(new Map([...pending].map(([k,at])=>[k,at-2000])));
  assert.equal((await study()).total,1);
  await assert.rejects(track({...two,tpOdds:20}),/changed/);
  const result=await Promise.allSettled([track(two),track(two)]);
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
  await assert.rejects(track(one),/Already tracked/);
  await save('fanduel',[row('Alex One',5.5,1.5,'main','rebounds')]);
  await save('tipico',[row('Alex One',5.5,2,'main','rebounds')]);
  const rebound=(await current()).find(r=>r.market==='rebounds');
  assert.ok(rebound);
  await assert.rejects(track(rebound),/Already tracked/);
  assert.equal((await activeLines()).filter(r=>r.game_id==='perf-fanduel').length,2);
  await save('tipico',[row('Alex One',16.5,1.6),row('Blair Two',14.5,1.85)]);
  await save('fanduel',[row('Alex One',17.5,1.93),row('Alex One',15.5,1.6,'alt'),row('Blair Two',14.5,1.95)]);
  await scanStudy();
  // Two changes inside a single scan interval must both reach history.
  const burst=[1.4,1.6].map((odds,i)=>({at:new Date(Date.now()-3+i),gameId:'perf-fanduel',book:'fanduel',
    rows:[row('Alex One',17.5,1.93),row('Alex One',15.5,odds,'alt')]}));
  await scanStudy(new Map(),burst);
  const open=await report({search:'alex'});
  assert.equal(open.overall.bets,1);
  const b=open.bets[0];
  assert.ok(b.high>b.current_quote.value);
  assert.equal(b.entry.line,15.5);
  assert.equal(b.entry.tpOdds,2);
  assert.equal(b.current_quote.tpMain,16.5);
  assert.equal(b.current_quote.fdMain,17.5);
  assert.equal(b.current_quote.source,'alt');
  assert.equal(b.current_quote.value,(2/(1.6*1.07)-1)*100);
  await pool.query("INSERT INTO line_scans(book,game_id,attempted_at,state,live_at) VALUES ('fanduel','perf-fanduel',now(),'live',now())");
  await scanStudy();
  const closed=await report({mode:'auto'});
  assert.equal(closed.overall.priced,1);
  assert.equal(closed.bets[0].closing.posted.value,b.current_quote.value);
  const status={type:{name:'STATUS_FINAL',completed:true,state:'post'}};
  const teams=['Away','Home'].map(displayName=>({team:{displayName}}));
  const event={id:'9',date:start.toISOString(),status,competitions:[{competitors:teams,status}]};
  const actor=(id,displayName,points)=>({athlete:{id,displayName},didNotPlay:false,stats:[points,'2','6']});
  const rows=[actor('1','Alex One','16'),actor('2','Blair Two','9')];
  const provider=async path=>path.startsWith('scoreboard')?{events:[event]}:{header:event,
    boxscore:{players:[{...teams[0],statistics:[{labels:['PTS','REB','AST'],athletes:rows}]},teams[1]]}};
  await settleDue(provider);
  const settled=await report({});
  assert.equal(settled.overall.roi,0);
  assert.equal(settled.overall.winRate,50);
  assert.equal(settled.overall.games,1);
  assert.equal(settled.overall.payout,2);
  assert.equal(settled.dates.at(-1).profit,0);
  assert.equal(settled.byValue.reduce((n,r)=>n+r.bets,0),2);
  assert.equal((await report({status:'lost',market:'points',side:'over',mode:'manual',band:'0'})).overall.profit,-1);
  await pool.query("UPDATE paper_bets SET checked_at=now()-interval '5 hours'");
  rows[1].didNotPlay=true;
  await settleDue(provider);
  const corrected=await report({});
  assert.equal(corrected.overall.roi,50);
  assert.equal(corrected.overall.voids,1);
  assert.equal(corrected.total,2);
});
