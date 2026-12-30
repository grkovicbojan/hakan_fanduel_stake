import test from 'node:test';
import assert from 'node:assert/strict';
import {loadImage} from '@napi-rs/canvas';
import {compactHistory,alertData,alertText,eventButtons} from '../src/projects/tipico-phase-2/alertData.js';
import {historyForBatch,marketTimeline} from '../src/projects/tipico-phase-2/alertHistory.js';
import {presentAlert} from '../src/projects/tipico-phase-2/telegramPresentation.js';
import {valueMessage} from '../src/projects/tipico-phase-2/valueAlerts.js';
import {project} from '../src/projects/tipico-phase-2/compare.js';
import {sendTelegram} from '../src/common/telegram.js';

const at=new Date('2026-12-30T13:47:37Z');
const sample={player:'Jalen Duren',playerKey:'jalenduren',game:'New Orleans Pelicans @ Detroit Pistons',
  fdGame:'111',tpGame:'222',side:'under',fdLine:10.5,tpLine:10.5,fdOdds:1.61,tpOdds:1.8,
  fdMain:{line:11.5,odds:1.9},kind:'alt',fair:1.7227,margin:7,value:(1.8/1.7227-1)*100,
  fdUrl:'https://sportsbook.fanduel.com/basketball/nba/away-@-home-111',
  tpUrl:'https://sports.tipico.de/de/event/222?t=match',start:'2026-12-31T00:10:00Z'};
const history=[[12.5,1.85],[12.5,1.88],[12.5,1.86],[13.5,1.94],[13.5,1.95],[13.5,1.95],[11.5,1.90],[14.5,2]]
  .map(([fdLine,under],i)=>({fdLine,over:1.7+i/100,under,openingKnown:true,changedAt:new Date(+at+(i-6)*60000)}));

test('Opening, last two relevant changes and current, never future or opposite-only changes',()=>{
  const rows=compactHistory(history,sample,at);
  assert.deepEqual(rows.map(r=>[r.line,r.odds,r.label,r.delta]),[
    [12.5,'1.85','Open',0],[13.5,'1.94','',1],[13.5,'1.95','',0],[11.5,'1.90','Current',-1]]);
  assert.equal(rows[2].time,'14:45:37');
  assert.equal(rows.filter(r=>r.current).length,1);
  assert.equal(compactHistory([history[6]],sample,at)[0].label,'Open · Current');
  const seen=compactHistory([{...history[6],openingKnown:false}],sample,at);
  assert.deepEqual(seen.map(r=>r.label),['First seen · Current']);
  assert.equal(compactHistory([],sample,at)[0].label,'Current');
  assert.deepEqual(compactHistory([],{...sample,fdMain:null,reference:null},at),[]);
});

test('Posted ALT uses the selected side’s raw MAIN and the matching ALT for Value, not the MAIN price',()=>{
  const q=(book,source,side,line,odds)=>({book,source,side,line,odds,player_name:sample.player,
    player_key:sample.playerKey,game_id:book,game_name:sample.game,teams_key:'a-b',market:'points',last_seen_at:at});
  const quotes=new Map();
  const input=[q('fanduel','main','over',11.5,1.83),q('fanduel','main','under',11.5,1.90),
    q('tipico','main','under',10.5,1.80),...[4.5,9.5,14.5,19.5].map((n,i)=>
      q('fanduel','milestone','over',n,[1.1,1.58,2.4,4.6][i]))];
  project(input,false,quotes);
  const card=()=>valueMessage({row:[...quotes.values()][0],at},history).card;
  assert.equal(card().columns[2].label,'Fair Odds (Est.)');
  input.push(q('fanduel','alt','over',10.5,1.75));
  project(input,false,quotes);
  assert.equal(card().columns[2].label,'Fair Odds (Derived)');
  input.push(q('fanduel','alt','under',10.5,1.61));
  project(input,false,quotes);
  const actual=card();
  assert.deepEqual(actual.columns.map(c=>[c.value,c.sub]),[[11.5,'1.90'],[10.5,'1.80'],['1.7227','Under 10.5']]);
  assert.equal(actual.columns[2].label,'Fair Odds (ALT)');
  assert.equal(actual.oddsHeading,'Under Odds');
  assert.equal(actual.value,'+4.49%');
  assert.match(alertText(actual),/^<b>\+4\.49%<\/b>\nEV <b>\+4\.49%<\/b>/);
});

test('The third button links to only the exact fixture, player, market and side without login tokens',()=>{
  const {inline_keyboard:buttons}=eventButtons(sample);
  assert.equal(buttons.length,1);
  assert.equal(buttons[0].length,3);
  const url=new URL(buttons[0][2].url);
  assert.equal(url.origin,'https://sport.weienwong.online');
  assert.equal(url.pathname,'/tipico-phase-2');
  assert.deepEqual(Object.fromEntries(url.searchParams),{view:'history',game:'111',playerKey:'jalenduren',market:'points',side:'under'});
});

test('Native photo buttons survive the HTML fallback and update data is not repeated in a caption',async()=>{
  const event={type:'value',at,row:sample,last:2.31};
  const msg=await presentAlert(event,async()=>history,()=>false);
  assert.equal(msg.card.previous,'+2.31%');
  assert.equal(msg.card.value,'+4.49%');
  const img=await loadImage(msg.presentation.photo);
  assert.equal(img.width,1120);
  assert.ok(img.height>690 && img.height<810);
  const calls=[];
  await sendTelegram({chat:'sample',token:'fixture'},msg.text,null,async(url,init)=>{
    const b=init.body;calls.push(url.split('/').at(-1));
    assert.deepEqual(JSON.parse(b.get('reply_markup')),msg.keyboard);
    assert.equal(b.has('caption'),false);
    if(b.has('photo'))return new Response('',{status:413});
    assert.match(b.get('text'),/🔄 .*VALUE UPDATE/);
    assert.match(b.get('text'),/FD History · Line · Under Odds/);
    return Response.json({ok:true});
  },msg.presentation);
  assert.deepEqual(calls,['sendPhoto','sendMessage']);
});

test('History reads are shared within a batch and an archive failure cannot cancel an alert',async()=>{
  let n=0;
  const read=historyForBatch(async()=>{n++;return history;});
  await Promise.all([read(sample),read({...sample,side:'over'})]);
  assert.equal(n,1);
  const unavailable=historyForBatch(async()=>{throw Error('unavailable');});
  const msg=await presentAlert({type:'value',at,row:sample},unavailable,()=>false,'text');
  assert.equal(msg.card.history.length,1);
  assert.equal(msg.card.history[0].label,'Current');
  assert.equal(await presentAlert({type:'value',at,row:sample},read,()=>true),null);
});

test('Line moves without Value show the type and both sides, not a synthetic EV',()=>{
  const data=alertData({type:'movement',at,row:{player:'Test',game:'A @ B',fdLine:11.5,over:1.8,under:2,previous:12.5}});
  assert.equal(data.value,null);
  assert.equal(data.title,'FanDuel main line moved');
  assert.equal(data.columns[0].sub,'From 12.5');
  assert.doesNotMatch(alertText(data),/EV |Fair Odds|VALUE UPDATE/);
  assert.equal(data.oddsHeading,'Over / Under');
});

test('Secondary market history applies all withdrawals and new sides at one timestamp together',()=>{
  const p=(dt,line,side,odds)=>({at:new Date(+at+dt),line,side,odds});
  const lines=marketTimeline([p(0,6.5,'over',1.8),p(0,6.5,'under',1.9),p(1,6.5,'under',2),
    p(2,6.5,'over',null),p(2,6.5,'under',null),p(2,5.5,'over',1.65),p(2,5.5,'under',2.1)]);
  assert.deepEqual(lines.map(m=>[m.fdLine,m.over,m.under]),[[6.5,1.8,1.9],[6.5,1.8,2],[5.5,1.65,2.1]]);
});

test('A matched movement notice keeps the raw MAIN sides and all three links without inventing a Value',async()=>{
  const row={fdGame:sample.fdGame,player:sample.player,playerKey:sample.playerKey,game:sample.game,
    fdUrl:sample.fdUrl,fdLine:11.5,previous:12.5,over:1.90,under:1.85,
    tipicoDisplay:{game:sample.tpGame,url:sample.tpUrl,line:10.5,over:1.8,under:2}};
  const msg=await presentAlert({type:'movement',row,at},async()=>history,()=>false,'text');
  assert.equal(msg.keyboard.inline_keyboard[0].length,3);
  assert.deepEqual(msg.card.columns.map(c=>[c.value,c.sub]),[[11.5,'1.90 / 1.85'],[10.5,'1.80 / 2.00']]);
  assert.ok(msg.text.includes('12.5 → 11.5'));
  assert.equal(msg.card.value,null);
});

test('Full History is time-scoped, handles a single first observation and a return to a previous price',()=>{
  const later=history.slice(-1);
  const single=compactHistory(later,sample,at);
  assert.equal(single[0].label,'Current');
  const rows=[1.9,1.8,1.9].map((under,i)=>({...history[i],fdLine:11.5,under}));
  assert.deepEqual(compactHistory(rows,sample,at).map(h=>h.odds),['1.90','1.80','1.90']);
});
