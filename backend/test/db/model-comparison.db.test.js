import test from 'node:test';
import assert from 'node:assert/strict';
import { env } from '../../src/common/config/env.js';
import { pool } from '../../src/common/db/pool.js';
import { ensureLineSchema } from '../../src/common/lines/store.js';
import { schema } from '../../src/projects/tipico-phase-2/schema.js';
import { collectSamples } from '../../src/projects/tipico-phase-2/experiment/source.js';

if (!env.dbName.endsWith('_test')) throw Error('Test database required');

test('Blind experiment: same timestamp, complete ladder, pre-match cutoff and read-only source',async t=>{
  await ensureLineSchema();
  await pool.query(schema);
  const client=await pool.connect();
  t.after(async()=>{
    try {
      await client.query('ROLLBACK');
      for (const table of ['line_odds_history','line_odds','line_games','p2_games']) {
        await client.query("DELETE FROM "+table+" WHERE game_id IN ('model-fanduel','model-tipico')");
      }
    } finally { client.release();await pool.end(); }
  });
  await client.query('BEGIN');
  const base=new Date('2026-12-20T16:00:00Z');
  const kickoff=new Date(+base+90000);
  for (const book of ['fanduel','tipico']) {
    await client.query(`INSERT INTO line_games(book,game_id,teams_key,game_name,page_url,start_time,first_seen_at,last_seen_at)
      VALUES ($1,$2,'test-model','Away @ Home','https://example.invalid',$3,$4,$4)`,[book,'model-'+book,kickoff,base]);
    await client.query(`INSERT INTO line_odds(book,game_id,player_key,market,side,line,source,section,player_name,odds,first_seen_at,last_seen_at,changed_at)
      VALUES ($1,$2,'fixture','points','over',9.5,'milestone','test','Fixture Player',1.2,$3,$3,$3)`,[book,'model-'+book,new Date(+base-5000)]);
  }
  await client.query("INSERT INTO p2_games(game_id,starts,live_at) VALUES ('model-fanduel',$1,$2)",[kickoff,new Date(+base+30000)]);
  async function post(book,seconds,source,side,line,odds,event='new') {
    await client.query(`INSERT INTO line_odds_history(book,game_id,player_key,market,side,line,source,odds,event,at)
      VALUES ($1,$2,'fixture','points',$3,$4,$5,$6,$7,$8)`,[book,'model-'+book,side,line,source,odds,event,new Date(+base+seconds*1000)]);
  }
  await post('tipico',-2,'main','over',16.5,1.9);
  await post('tipico',1,'main','over',16.5,3,'change');
  for(const [x,odds] of [[4.5,1.05],[9.5,1.2],[14.5,1.45],[19.5,2.6],[24.5,5.8]]) {
    await post('fanduel',0,'milestone','over',x,odds);
  }
  for(const [seconds,line] of [[0,16.5],[10,18.5],[31,15.5]]) {
    await post('fanduel',seconds,'main','over',17.5,1.94,seconds?'change':'new');
    await post('fanduel',seconds,'main','under',17.5,1.82,seconds?'change':'new');
    await post('fanduel',seconds,'alt','over',line,1.8);
  }
  // Only one of five milestones changed at the second observation.
  await post('fanduel',10,'milestone','over',9.5,1.22,'change');
  // A later mutable page with stale milestone rows must not enter the report.
  const updateTime=new Date(+base+20000);
  await client.query("UPDATE line_games SET main_seen_at=$1 WHERE game_id='model-fanduel'",[updateTime]);
  for (const [source,side,line] of [['main','over',17.5],['main','under',17.5],['alt','over',13.5]]) {
    await client.query(`INSERT INTO line_odds(book,game_id,player_key,market,side,line,source,section,player_name,odds,first_seen_at,last_seen_at,changed_at)
      VALUES ('fanduel','model-fanduel','fixture','points',$1,$2,$3,'test','Fixture Player',1.8,$4,$4,$4)`,[side,line,source,updateTime]);
  }
  await client.query('COMMIT');
  await client.query('BEGIN READ ONLY');
  const samples=(await collectSamples(client)).filter(r=>r.gameId==='model-fanduel');
  assert.equal(samples.length,1);
  assert.equal(samples[0].target,16.5);
  assert.equal(samples[0].tp.odds,1.9);
  assert.equal(samples[0].actual,1.8*1.07);
  assert.equal(samples[0].models.every(Number.isFinite),true);
});
