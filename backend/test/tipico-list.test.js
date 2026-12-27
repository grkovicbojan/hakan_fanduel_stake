import test from 'node:test';
import assert from 'node:assert/strict';
import { lastTipicoList, selectTipicoGames } from '../src/common/lines/tipicoList.js';
import { parseTipicoGameList } from '../src/common/lines/tipico.js';
import { listHealth, tipicoHealth } from '../../frontend/src/common/tipicoHealth.js';

const now = Date.parse('2026-12-27T04:38:00Z');
const at = new Date(now);
const game = (gameId,minutes) => ({gameId,startTime:new Date(now+minutes*60000).toISOString()});
const client = {online:true,running:true,summary:'Last round '+at.toISOString()+': 0 of 0 games, 0 prices, 0 errors'};

test('One already live game is a successful list, not a price or a parser error',()=>{
  const states = new Map([['736635910',{live_at:new Date(now-3500000)}]]);
  assert.deepEqual(selectTipicoGames([game('736635910',-58)],states,at,0),[]);
  const list=lastTipicoList();
  assert.deepEqual(list,{checkedAt:at,listed:1,upcoming:0,live:1,past:0,unparsed:0});
  assert.equal(listHealth(list,now).waiting,true);
  assert.equal(listHealth(list,now+600000),null);
  assert.equal(tipicoHealth(client,now,list)[1],'No pre-match games');
  assert.equal(tipicoHealth({...client,online:false},now,list)[1],'No heartbeat');
});

test('Future games, unknown times and verified delays are eligible; live wins over the schedule',()=>{
  const games=[game('future',5),game('past',-3),game('delay',-1),game('live',8),{gameId:'unknown',startTime:null}];
  const states=new Map([['delay',{pre_until:new Date(now+30000)}],['live',{live_at:at}]]);
  assert.deepEqual(selectTipicoGames(games,states,at,0).map(g=>g.gameId),['delay','future','unknown']);
  assert.equal(listHealth(lastTipicoList(),now).waiting,false);
  assert.equal(lastTipicoList().past,1);
  selectTipicoGames([],states,new Date(now-1000),0);
  assert.equal(lastTipicoList().upcoming,3);
});

test('Malformed, partial and unrecognized game lists do not look like an idle collector',()=>{
  const stats={};
  const page=s=>'<script type="application/ld+json">'+s+'</script>';
  const games=parseTipicoGameList(page('{"@type":"SportsEvent"')+page('[{"@type":"SportsEvent","homeTeam":"A"}]'),undefined,stats);
  assert.equal(stats.unparsed,2);
  selectTipicoGames(games,new Map(),at,stats.unparsed);
  assert.equal(tipicoHealth(client,now,lastTipicoList())[1],'Check NBA list');
  assert.equal(listHealth({...lastTipicoList(),unparsed:0},now).problem,true);
  assert.equal(listHealth({...lastTipicoList(),listed:1,live:1},now).waiting,false);
});
