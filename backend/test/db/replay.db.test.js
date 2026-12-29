import test from 'node:test';
import assert from 'node:assert/strict';
import {pool} from '../../src/common/db/pool.js';
import {env} from '../../src/common/config/env.js';
import {ensureLineSchema,ingestPage} from '../../src/common/lines/store.js';
import {schema as phaseSchema} from '../../src/projects/tipico-phase-2/schema.js';
import {initStudy,study} from '../../src/projects/performance/store.js';
import {report} from '../../src/projects/performance/report.js';
import {archive} from '../../src/projects/performance/archive.js';

if(!env.dbName.endsWith('_test'))throw Error('Isolated database required');
test('Replay import is idempotent, excludes future fixtures and never modifies live study entries',async t=>{
  await ensureLineSchema();await pool.query(phaseSchema);await initStudy();
  t.after(async()=>{
    await pool.query('TRUNCATE paper_ticks,paper_bets,paper_study,paper_replays');
    for(const table of ['line_odds','line_games','line_odds_history','line_mainline_history','line_scans','p2_games'])
      await pool.query("DELETE FROM "+table+" WHERE game_id IN ('archive-fanduel','archive-tipico')");
    await pool.end();
  });
  const start=new Date('2018-01-01T02:00Z');
  const page=(book,delta,price)=>ingestPage({book,gameId:'archive-'+book,teamsKey:'away-home',gameName:'Away @ Home',
    pageUrl:'https://example.invalid',at:new Date(+start+delta),startTime:start,sections:['main'],
    rows:[{playerKey:'alexone',playerName:'Alex One',odds:price,line:15.5,market:'points',side:'over',section:'main',source:'main'}]});
  await page('tipico',-120000,2);
  await page('fanduel',-115000,1.8);
  await page('fanduel',-10000,1.6);
  await page('fanduel',5000,2.5);
  const {rows:[initial]}=await pool.query(`INSERT INTO paper_bets
    (fd_game,player_key,entry,recorded_at,starts,manual,current_quote,low,high)
    VALUES ('live','alexone','{"market":"points","tpOdds":1.7,"value":4}','2019-02-02','2019-02-05',false,'{}',4,4)
    RETURNING *`);
  await pool.query('UPDATE paper_study SET total=1');
  const status={type:{name:'STATUS_FINAL',state:'post',completed:true}};
  const teams=['Away','Home'].map(displayName=>({team:{displayName}}));
  const event={id:'42',date:start.toISOString(),status,competitions:[{status,competitors:teams}]};
  const score=async path=>path.startsWith('scoreboard')?{events:[event]}:{
    header:event,plays:[{type:{text:'Jump Ball'},clock:{displayValue:'12:00'},period:{number:1},wallclock:start.toISOString()}],
    boxscore:{players:[{...teams[0],statistics:[{labels:['PTS','REB','AST'],athletes:[{athlete:{id:'1',displayName:'Alex One'},
      stats:['16','5','3'],didNotPlay:false}]}]},teams[1]]}};
  const preview=await archive({score});
  assert.equal(preview.counts.recorded,1);
  assert.equal((await study()).total,1);
  const applied=await archive({score,apply:true});
  assert.equal(applied.counts.added,1);
  assert.equal((await archive({score,apply:true})).counts.added,0);
  const replay=await report({mode:'history'});
  assert.equal(replay.bets[0].entry.raw,1.8);
  assert.equal(replay.bets[0].closing.posted.raw,1.6);
  assert.equal(replay.bets[0].result.actual,16);
  assert.equal(replay.overall.roi,100);
  assert.equal(replay.dates[0].day,'2018-01-01');
  assert.equal(replay.archive[0].players,1);
  assert.deepEqual(replay.archive[0].roster,[{player:'Alex One',reason:'recorded'}]);
  assert.equal(replay.archive[0].recorded,1);
  assert.equal((await report({mode:'live'})).overall.bets,1);
  assert.equal((await report({mode:'auto'})).overall.bets,1);
  assert.equal((await report({mode:'manual'})).overall.bets,0);
  assert.equal((await report({})).overall.bets,2);
  assert.equal((await study()).total,2);
  assert.deepEqual((await pool.query('SELECT * FROM paper_bets WHERE id=$1',[initial.id])).rows[0],initial);
});
