import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {env} from '../../src/common/config/env.js';
import {pool} from '../../src/common/db/pool.js';
import {ensureLineSchema} from '../../src/common/lines/store.js';
import {upsertOddInfos,getOddsByUrl} from '../../src/projects/sportsbook/db/oddRepo.js';
import {upsertComparedInfo,getDashboardRows} from '../../src/projects/sportsbook/db/comparisonRepo.js';

test('Sportsbook retires missing categories, late writes and stale fixture pairs',async t=>{
  if (!env.dbName.endsWith('_test')) throw Error('Isolated database required');
  t.after(()=>pool.end());
  await ensureLineSchema();
  const sql=readFileSync(new URL('../../src/common/db/schema.sql',import.meta.url),'utf8');
  await pool.query(sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS match_infos'),sql.indexOf('CREATE TABLE IF NOT EXISTS match_website_infos')));
  await pool.query(sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS odd_infos'),sql.indexOf('CREATE TABLE IF NOT EXISTS alert_infos')));
  await pool.query('TRUNCATE scraped_infos,odd_infos,compared_infos,match_infos');
  await pool.query('CREATE TABLE IF NOT EXISTS match_website_infos (name text,url text,start_time timestamptz,timestamp timestamptz)');
  await pool.query("INSERT INTO match_infos(baseline_url,comparison_url,name,baseline_match_url,comparison_match_url) VALUES ('fd','stake','match','A','B')");
  const t0=new Date(Date.now()-10000),t1=new Date(Date.now()-2000);
  const save=async(url,at,category,value)=>{
    await pool.query("INSERT INTO scraped_infos(url,timestamp,result) VALUES($1,$2,'snapshot') ON CONFLICT(url) DO UPDATE SET timestamp=$2",[url,at]);
    await upsertOddInfos([{url,category,value}],at);
  };
  await save("A",t0,"points",1.8);
  await save("B",t0,"points",2.1);
  await upsertComparedInfo({name:"match",baselineMatchUrl:"A",comparisonMatchUrl:"B",category:"points",
    baselineValue:1.8,comparisonValue:2.1,baselineTimestamp:t0,comparisonTimestamp:t0,arbitrage:2.1/1.8*100});
  assert.equal((await getDashboardRows()).length,1);
  await save("B",t1,"assists",1.85);
  assert.equal((await getDashboardRows()).length,0);
  assert.deepEqual((await getOddsByUrl("B")).map(r=>r.category),["assists"]);
  await upsertOddInfos([{url:"B",category:"assists",value:20}],t0);
  assert.equal((await getOddsByUrl("B"))[0].value,1.85);
  await upsertOddInfos([{url:"B",category:"points",value:2.1}],t1);
  assert.equal((await getDashboardRows()).length,1);
  await pool.query("UPDATE match_infos SET comparison_match_url='C'");
  assert.equal((await getDashboardRows()).length,0);
});
