import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultsForStudy} from '../../shared/research.mjs';
import {pairFixtures,replayGame} from '../src/projects/performance/replay.js';
import {reviewedInactive} from '../src/projects/performance/archive.js';

const date=ms=>new Date(Date.UTC(2026,11,20,12)+ms);
const fixture=(book,overrides={})=>({book,game_id:book,teams_key:'a-b',game_name:'A @ B',
  players:{alextest:'Alex Test'},first:date(0),last:date(30000),start:date(30000),...overrides});
const tp=fixture('tipico'),fd=fixture('fanduel');
const line=(book,ms,odds,fields={})=>({at:date(ms),id:ms,book,game_id:book,market:'points',
  player_key:'alextest',line:15.5,side:'over',source:'main',odds,event:odds?'change':'gone',...fields});
const t=(...args)=>line('tipico',...args),f=(...args)=>line('fanduel',...args);
const replay=(events,overrides={})=>replayGame({events,tp,fd,cutoff:tp.start,settings:defaultsForStudy,...overrides});

test('Historical fixture pairing rejects rematches without a unique overlap in both directions',()=>{
  const old=fixture('fanduel',{start:date(86400000)});
  assert.equal(pairFixtures([tp],[old])[0].fd,old);
  assert.equal(pairFixtures([tp],[fd,old])[0].fd,null);
  assert.equal(pairFixtures([tp,tp],[fd])[0].fd,null);
  assert.equal(pairFixtures([tp],[{...old,game_name:'B @ A'}])[0].fd,null);
  assert.equal(pairFixtures([tp],[{...fd,first:date(660000),last:date(661000)}])[0].fd,null);
});

test('A replay freezes the first stable entry, never the best later price or a post-tip quote',()=>{
  const initial=[f(0,1.7),t(100,2),f(550,1.65)];
  const later=[t(10000,2.25),f(12000,null),f(12000,1.93,{line:16.5}),
    f(12000,1.61,{source:'alt'}),f(25000,1.61,{source:'alt',event:'confirm'}),
    f(30000,3.2,{source:'alt'}),t(30001,4)];
  const [bet]=replay([...later,...initial]).bets;
  assert.deepEqual(bet.entry,replay(initial).bets[0].entry);
  assert.equal(+bet.at,+date(1550));
  assert.equal(bet.entry.tpOdds,2);
  assert.equal(bet.entry.raw,1.65);
  assert.equal(bet.entry.origin,'history');
  assert.equal(bet.closing.posted.raw,1.61);
  assert.equal(bet.closing.posted.age,5);
  assert.equal(bet.closing.posted.value,(2/(1.61*1.07)-1)*100);
  assert.equal(bet.ticks.at(-1).quote.tpCurrent,2.25);
  assert.ok(bet.ticks.every(r=>r.at<tp.start));
});

test('No replay from a short price, copied pair, expired side, future price or unsupported threshold',()=>{
  for(const events of [
    [t(0,2),f(29400,1.6)], [t(0,2),f(100,1.6),f(1100,null)],
    [t(0,2),f(100,1.7),t(200,null),t(3000,2,{event:'confirm'})],
    [t(0,2),f(30000,1.6)], [t(-599500,2),f(0,1.7)],
    [t(0,2,{line:90.5}),f(0,1.6)], [t(0,2),f(0,1.6,{line:16.5})],
    [t(0,2),f(0,1.6,{line:16.5}),f(100,null,{line:16.5}),f(100,1.6)]
  ]) assert.equal(replay(events).bets.length,0);
});

test('First price on either side wins once; computed Under is not a posted close',()=>{
  const inputs=[t(0,2,{side:'under'}),f(0,2.6,{source:'alt'}),t(3000,2.5),f(3000,1.5,{source:'alt'})];
  const {bets}=replay(inputs);
  assert.equal(bets.length,1);
  assert.equal(bets[0].entry.source,'derived');
  assert.equal(bets[0].entry.side,'under');
  assert.equal(bets[0].closing.posted,null);
  assert.ok(bets[0].closing.calculated);
  assert.equal(replay([t(0,2),f(100,1.6)],{settings:{...defaultsForStudy,minimum:90}}).bets.length,0);
});

test('Reviewed inactive evidence is limited to the specified event and absent player',()=>{
  const listing={event:'99',name:'Alex Test',evidence:'https://statsdmz.nba.com/pdfs/20261218/20261218_ORLBKN.pdf#page=1'};
  const application=(id,name='Alex Test',teams=[{},{}])=>reviewedInactive([listing],{id},{boxscore:{players:teams}},{playerKey:'alextest',player:name});
  assert.equal(application('99').status,'void');
  assert.equal(application('98'),null);
  assert.equal(application('99','Other'),null);
  assert.equal(application('99','Alex Test',[{}, {statistics:[{athletes:[{athlete:{displayName:'Alex Test'}}]}]}]),null);
});
