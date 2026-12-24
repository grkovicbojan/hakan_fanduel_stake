import {test} from "node:test";
import assert from "node:assert/strict";
import {compareMainLines} from "../src/projects/tipico-phase-1/compare.js";
import {project} from "../src/projects/tipico-phase-2/compare.js";
import {extractDetailFromWebsite} from "../src/projects/sportsbook/extractors/index.js";
import {oddRowsFromStakeOddsDataPayload} from "../src/projects/sportsbook/extractors/stake.js";
import {Budget} from "../src/projects/betburger/budget.js";
import {normalizeArbs,normalizeValuebetsV2} from "../src/projects/betburger/normalize.js";

const point=(book,line,override={})=>({book,game_id:book,teams_key:"okc-min",game_name:"OKC @ Minnesota",
  player_name:"Rudy Gobert",player_key:"rudygobert",market:"points",source:"main",side:"under",line,
  odds:1.95,last_seen_at:new Date(),...override});

test("Gobert 9.5 vs 90.5 cannot produce a main comparison, estimate or ALT alert in either version",()=>{
  const f=point("fanduel",9.5);
  const t=point("tipico",90.5);
  assert.deepEqual(compareMainLines([f],[t]),[]);
  assert.equal(project([f,t,{...f,source:"alt",line:90.5}]).filter(r=>r.relevant).length,0);
  assert.equal(compareMainLines([f],[{...t,line:9.5}]).length,0);
  assert.equal(compareMainLines([f],[{...t,line:20.5}]).length,1);
  assert.equal(compareMainLines([point("fanduel",55.5)],[point("tipico",61.5)]).length,1);
});
test("ambiguous aliases never duplicate the same FanDuel player",()=>{
  const alias = (name)=>point("tipico",11.5,{player_key:name.toLowerCase()+"johnson",player_name:name+" Johnson"});
  const fd=point("fanduel",9.5,{player_key:"cameronjohnson",player_name:"Cameron Johnson"});
  assert.deepEqual(compareMainLines([fd],[alias("Cam"),alias("Camer")]),[]);
});
test("invalid prices cannot become favorable comparisons",()=>{
  for (const odds of [0,1,NaN,Infinity,null]) {
    assert.equal(compareMainLines([point("fanduel",9.5)],[point("tipico",10.5,{odds})]).length,0);
  }
});

const url="https://sportsbook.fanduel.com/basketball/nba/a-@-b-101";
test("Sportsbook: EVEN and Unicode minus are decimalized; malformed US odds are ignored",()=>{
  const html = '<li><div aria-label="Player Points"></div>' +
    ['Over 9.5, EVEN','Under 9.5, −120','Over 10.5, -0','Over 11.5, -20'].map(v=>
      '<div aria-label="Rudy Gobert, '+v+' Odds"></div>').join("")+'</li>';
  assert.deepEqual(extractDetailFromWebsite(html,url).map(r=>r.value),[2,1+100/120]);
});
test("Stake: include supported made threes; reject disabled outcomes and invalid lines",()=>{
  const player={competitorName:"Test Player",marketName:"threesmade",outcomes:[
    {line:2.5,over:2,under:1.8},{line:3.5,over:3,active:false},{line:"",over:2},{line:"Infinity",over:1.8}]};
  const rows=oddRowsFromStakeOddsDataPayload({swishMarkets:{playerProps:[player]}},url);
  assert.deepEqual(rows.map(x=>x.category),["MadeThrees-Over-2.5+Points:TestPlayer","MadeThrees-Under-2.5+Points:TestPlayer"]);
});
test("BetBurger never admits a page larger than the rolling result budget",()=>{
  const b=new Budget({maxRequestsPerHour:100,maxResultsPerMinute:5});
  assert.equal(b.canSend(1000,30),false);
  b.seed([1,2,3,4],[]);
  b.update({maxRequestsPerHour:2,maxResultsPerMinute:5});
  assert.equal(b.waitMs(2000000,1),1600003);
});
test("BetBurger: invalid odds or leg identities never create opportunities",()=>{
  const arb={id:"bad",bet1_id:"x",bet2_id:"y",percent:4};
  const bets=[{id:"x",bookmaker_id:1,koef:2.0},{id:"y",bookmaker_id:2,koef:0}];
  assert.equal(normalizeArbs({arbs:[arb],bets},"live").invalid,1);
  assert.equal(normalizeArbs({arbs:[{...arb,bet2_id:"x"}],bets},"live").invalid,1);
  const value={valuebet_id:1,bookmaker_id:"invalid",market_and_bet_type:2,odds:1,percent:5};
  assert.equal(normalizeValuebetsV2({valuebets:[value]},"live").invalid,1);
});

import {firstJump,scoreboardMatch,nbaDay} from "../src/common/lines/gameClock.js";
import {replayForecasts} from "../src/projects/tipico-phase-2/evaluate.js";
import {favoriteTransitions,deliveryFor} from "../src/projects/tipico-phase-2/personal.js";

test("scoreboard: New York date, event identity, start uncertainty and the first jump",()=>{
  const game={teams_key:"brooklynnets-sanantoniospurs",start:new Date("2026-12-24T00:40:00Z")};
  const event={id:"101",date:"2026-12-24T00:30Z",competitions:[{competitors:["Brooklyn Nets","San Antonio Spurs"].map(displayName=>({team:{displayName}}))}],status:{period:0,type:{state:"pre",name:"STATUS_SCHEDULED"}}};
  assert.equal(nbaDay(game.start),"20261223");
  assert.equal(scoreboardMatch([event],game).state,"pre");
  assert.equal(scoreboardMatch([event,event],game),null);
  assert.equal(scoreboardMatch([event],{...game,start:new Date(+game.start+3600001)}),null);
  assert.equal(scoreboardMatch([event],{...game,teams_key:"other-team"}),null);
  event.status.period=1;
  const match=scoreboardMatch([event],game);
  assert.equal(match.state,"closed");
  const at=+game.start+17000;
  const data={header:{id:"101"},plays:[{period:{number:1},clock:{displayValue:"12:00"},type:{text:"Jumpball"},wallclock:new Date(at).toISOString()}]};
  assert.equal(+firstJump(data,match,at+1),at);
  assert.equal(firstJump(data,match,at-1),null);
  assert.equal(firstJump(data,{...match,id:"100"},at+1),null);
});

test("favorite moved/withdrawn events use old selection ID and stay private; same-bet ALT switch is not a withdrawal",()=>{
  const f=point("fanduel",10.5), t=point("tipico",11.5);
  const [old]=project([f,t],true);
  const profile={favorite:{bet:old.bet,threshold:5}};
  const moved=project([f,{...t,line:12.5}],true);
  const [change]=favoriteTransitions([old],moved,new Date());
  assert.match(change.row.status,/11.5 moved to 12.5/);
  assert.equal(deliveryFor(change,["favorite"],profile).type,"favorite");
  assert.equal(deliveryFor(change,["favorite"],profile,true),null);
  assert.equal(deliveryFor(change,["favorite"],{}),null);
  assert.equal(deliveryFor(change,["new","line","odds"],profile),null);
  assert.match(favoriteTransitions([old],[],new Date())[0].row.status,/unavailable/);
  assert.equal(favoriteTransitions([old],project([f,t,{...f,line:11.5,source:"alt"}]),new Date()).length,0);
});

test("watchlist subscriptions only receive chosen player markets",()=>{
  const event={type:"watchMarket",row:{playerKey:"smith",details:[{kind:"alt"},{kind:"milestone"}]}};
  for(const markets of [["main"],["combo"]])assert.equal(deliveryFor(event,["watch"],{watch:true,markets}),null);
  assert.deepEqual(deliveryFor(event,["watch"],{watch:true,markets:["alt"]}).row.details,[{kind:"alt"}]);
  assert.equal(deliveryFor(event,["watch"],{}),null);
});
test("historical scoring counts each resolved quote once and never uses future observations",()=>{
  const sample={prediction:{fdGame:"f",playerKey:"x",fdLine:15.5,reference:16.5,fair:1.8,side:"over"},actual_fair:2,predicted_at:new Date(500),resolved_at:new Date(1000)};
  const records=[9.5,14.5,19.5].map((line,i)=>({at:new Date(300),game_id:"f",player_key:"x",source:"milestone",side:"over",line,odds:1.1+i*.5}));
  const result=replayForecasts([sample],records);
  assert.equal(result[0].n,1);
  assert.deepEqual(replayForecasts([sample,sample],[...records,{...records[0],at:new Date(600),odds:30}]),result);
});

import {validateProfile} from "../src/projects/tipico-phase-2/profiles.js";
test("player links reject a different athlete, credentials and other sites; strip query strings",()=>{
  const base="https://sportsbook.fanduel.com/teams/nba/roster/rudy-gobert-2178";
  assert.equal(validateProfile("rudygobert",base+"?source=share"),base+"/player-props");
  assert.equal(validateProfile("paytonpritchard",base),null);
  assert.equal(validateProfile("rudygobert",base.replace("https://","https://user@")),null);
  assert.equal(validateProfile("rudygobert",base.replace("sportsbook.fanduel.com","other.invalid")),null);
});
