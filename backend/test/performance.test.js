import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultsForStudy,parseCuts,bucket,errorCuts} from '../../shared/research.mjs';
import {reprice,selectRows,defaultSelection,diagnose,distribution} from '../../frontend/src/projects/tipico-phase-2/modelStats.js';
import {researchProps} from '../src/common/lines/researchMarkets.js';
import {parseTipicoPlayers} from '../src/common/lines/tipico.js';
import {playerResult} from '../src/projects/performance/settle.js';
import {priceAt,closing,settingsFrom} from '../src/projects/performance/pricing.js';

test('Research ranges are half-open, configurable and unbounded; margin is applied equally',()=>{
  assert.deepEqual(parseCuts('1, 2, 30, 5000'),[1,2,30,5000]);
  assert.throws(()=>parseCuts('2,2'));
  assert.throws(()=>settingsFrom({...defaultsForStudy,markets:['other']}));
  assert.equal(bucket(30,errorCuts),errorCuts.length);
  assert.equal(bucket(99999,errorCuts),errorCuts.length);
  const row={side:'over',target:20.5,market:'points',main:[9.5,1.9009,1.8696],actual:8.56,alt:8,at:'2026-12-27T22:22:00Z',
    milestones:[[4.5,1.15],[9.5,1.90],[14.5,3.55],[19.5,8.50],[24.5,16],[29.5,36]],models:[10.29,10.25,10.39]};
  const updated=reprice([row],5)[0];
  assert.equal(updated.actual,8.4);
  assert.ok(updated.models.every(Number.isFinite));
  assert.equal(row.actual,8.56);
  const selection=selectRows([row],defaultSelection);
  assert.equal(selection[0].distance,'4+ pts');
  assert.equal(selectRows([row],{...defaultSelection,market:'assists'}).length,0);
  assert.equal(selectRows([row],{...defaultSelection,from:'2026-12-28'}).length,0);
  assert.ok(diagnose(row).some(s=>s.includes('opposite order')));
  const bins=distribution(selection,errorCuts);
  assert.deepEqual(bins.at(-2).counts,[1,0,1]);
  assert.deepEqual(bins.at(-3).counts,[0,1,0]);
});

test('Full-game supplemental markets parse without mixing point, rebound, assist or PRA ladders',()=>{
  const item=(title,text)=>`<li><span aria-label="${title}" role="button" aria-expanded="true"></span><button aria-label="${text}" role="button" aria-selected="false"></button></li>`;
  const data=researchProps(item('Player Points','A Test, Over 4.5, -120 Odds')+
    item('Player Rebounds','A Test, Over 4.5, -120 Odds')+item('Player Assists','A Test, Under 4.5, -110 Odds')+
    item('1st Quarter - Player Assists','A Test, Under 4.5, -110 Odds')+
    item('A Test - Alt Rebounds','A Test - Alt Rebounds, 5.5 Over, +120 Odds')+
    item('Player Pts + Reb + Ast','A Test, Over 17.5, +110 Odds')+item('5+ Assists','A Test, +220'));
  assert.deepEqual(data.rows.map(r=>[r.market,r.source]),[['rebounds','main'],['assists','main'],['rebounds','alt'],['pra','main'],['assists','milestone']]);
  assert.ok(!data.sections.includes('main'));
  const tp=label=>`<span>A Test (A Team) Over/Under ${label}</span><div data-testid="odds-row"><div title="+">+</div><div>1.87</div></div>`;
  const lines=parseTipicoPlayers(tp('14.5 Points')+tp('6.5 Rebounds')+tp('4.5 Assists')+tp('25.5 Points + Rebounds + Assists'));
  assert.deepEqual(lines.rows.map(r=>r.market),['points','rebounds','assists','pra']);
  assert.ok(lines.rows.every(r=>r.source==='main'));
});

test('Closing uses last matching posted quote before tipoff, never an estimate or a later observation',()=>{
  const cutoff=new Date('2026-12-29T02:10:42Z');
  const tick=(seconds,fair,source)=>{
    const at=new Date(+cutoff+seconds*1000);
    return {at,quote:{observed:at,source,fair}};
  };
  const ticks=[tick(-100,1.7,'main'),tick(-10,1.8,'alt'),tick(-2,1.6,'estimated'),tick(0,2,'main')];
  const r=closing(ticks,cutoff,{tpOdds:1.89});
  assert.equal(r.posted.age,10);
  assert.ok(Math.abs(r.posted.value-5)<1e-9);
  assert.equal(r.calculated.fair,1.6);
  assert.equal(closing(ticks.slice(2),cutoff,{tpOdds:1.89}).posted,null);
  const sample={source:'alt',side:'over',odds:2,line:13.5,last_seen_at:new Date()};
  assert.equal(priceAt([sample],13.5,'under',7).source,'derived');
  assert.equal(priceAt([sample],12.5,'under',7),null);
});

test('Only verified names and full statistics settle; explicit DNP and pushes are void',()=>{
  const actor={athlete:{id:'4',displayName:'Dejounte Murray'},stats:['23','2','6'],didNotPlay:false};
  const data={boxscore:{players:[{team:{displayName:'Phoenix Suns'},statistics:[{labels:['PTS','REB','AST'],athletes:[actor]}]},
    {team:{displayName:'Golden State Warriors'},statistics:[]}]}};
  const bet={teams:'goldenstatewarriors-phoenixsuns',player:'Dejounte Murray',playerKey:'dejountemurray',line:13.5,side:'under',market:'points'};
  assert.equal(playerResult(data,bet).status,'lost');
  assert.equal(playerResult(data,{...bet,market:'pra'}).actual,31);
  assert.equal(playerResult(data,{...bet,line:23}).status,'void');
  assert.equal(playerResult(data,{...bet,player:'D Test',playerKey:'dtest'}),null);
  actor.stats=[];
  assert.equal(playerResult(data,bet),null);
  actor.didNotPlay=true;
  assert.equal(playerResult(data,bet).status,'void');
});
