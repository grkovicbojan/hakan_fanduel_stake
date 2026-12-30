import test from 'node:test';
import assert from 'node:assert/strict';
import { project } from '../src/projects/tipico-phase-2/compare.js';
import { Monitor } from '../src/projects/tipico-phase-2/monitor.js';
import { valueAlertFor, valueMessage } from '../src/projects/tipico-phase-2/valueAlerts.js';
import { defaults } from '../../shared/marketRules.mjs';

const quote = (book,line,odds,side='over',source='main') => ({
  book, game_id:book, teams_key:'a-b', game_name:'A @ B', player_key:'mikalbridges', player_name:'Mikal Bridges',
  market:'points', side, source, line, odds, last_seen_at:new Date()
});
const fd=(...args)=>quote('fanduel',...args);
const tp=(...args)=>quote('tipico',...args);
const milestone=(x,odds)=>fd(x,odds,'over','milestone');
const snapshot = rows => {
  const quotes = new Map();
  const regular=project(rows,false,quotes);
  assert.deepEqual(regular,project(rows));
  return [...quotes.values()];
};
const at=new Date('2026-12-25T13:00:24.939Z');
const notify=(row,accepted,rules=defaults)=>valueAlertFor({row,at},rules,accepted?.value);

function valueMonitor(t) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:+at});
  const alerts=[];
  const monitor=new Monitor(()=>{},(changes,expired)=>{
    for (const change of changes) {
      const alert=valueAlertFor(change,defaults,alerts.at(-1)?.row.value);
      if (alert && !expired(alert.row)) alerts.push({...alert,stale:()=>expired(alert.row)});
    }
  });
  monitor.ready=true;
  t.after(()=>monitor.stop());
  const observe=(row,initial=false)=>monitor.observeValues(new Map(row?[[row.bet,row]]:[]),initial);
  const advance=async ms=>{t.mock.timers.tick(ms);await monitor.queue;};
  return {monitor,observe,advance,alerts};
}

test('Value settling uses the last quote, not the highest estimate, across a switch to posted ALT',async t=>{
  const {observe,advance,alerts}=valueMonitor(t);
  const ladder=[milestone(9.5,1.25),milestone(14.5,1.6),milestone(19.5,2.3),tp(14.5,2)];
  const [estimate]=snapshot(ladder);
  const [actual]=snapshot([...ladder,fd(14.5,1.95,'over','alt')]);
  assert.ok(notify(estimate));
  assert.equal(notify(actual),null);
  observe(estimate);
  await advance(900);
  observe(actual);
  await advance(1000);
  assert.equal(alerts.length,0);
  observe(estimate);
  await advance(300);
  observe({...actual,fdOdds:1.7});
  await advance(1000);
  assert.equal(alerts.length,1);
  assert.equal(alerts[0].row.fdOdds,1.7);
  assert.equal(alerts[0].last,null);
});

test('Value settling cancels withdrawals, stale versions, expired quotes and shutdown without replay',async t=>{
  const {monitor,observe,advance,alerts}=valueMonitor(t);
  const [row]=snapshot([tp(15.5,2),fd(15.5,1.7)]);
  observe(row,true);
  observe(row);
  await advance(1000);
  assert.equal(alerts.length,0);
  const better={...row,tpOdds:2.1};
  observe(better);
  await advance(700);
  observe(null);
  observe(better);
  await advance(300);
  assert.equal(alerts.length,0);
  await advance(700);
  assert.equal(alerts.length,1);
  assert.equal(alerts[0].stale(),false);
  observe(row);
  observe(better);
  assert.equal(alerts[0].stale(),true);
  await advance(1000);
  observe({...row,tpOdds:2.2,expires:Date.now()+500});
  await advance(1000);
  observe({...row,tpOdds:2.3,start:new Date(Date.now()+500)});
  await advance(1000);
  observe({...row,tpOdds:2.4});
  await monitor.stop();
  await advance(1000);
  assert.equal(alerts.length,1);
});

test('A short-lived pre-ALT value is evaluated at observation time, before later input corrections',()=>{
  const sample = (over,under,m)=>snapshot([
    tp(13.5,1.85,'under'),fd(12.5,over),fd(12.5,under,'under'),
    milestone(4.5,1.02),milestone(9.5,m),milestone(14.5,2.3),milestone(19.5,5.5),milestone(24.5,14)
  ])[0];
  const first=sample(1+100/102,1.8,1+100/340);
  const corrected=sample(1+100/128,2,1+100/330);
  const message=valueMessage(notify(first));
  assert.match(message.snapshot,/Value \+3\.42% · Mikal Bridges · Under 13\.5/);
  assert.match(message.snapshot,/Tipico MAIN Under 13\.5 @ 1\.8500/);
  assert.match(message.snapshot,/Milestone estimate .*Not a posted price/);
  assert.match(message.snapshot,/Estimated fair odds 1\.7887/);
  assert.match(message.snapshot,/MAIN anchor 12\.5 · Over 1\.9804 \/ Under 1\.8000/);
  assert.ok(message.snapshot.includes(at.toISOString()));
  assert.equal(corrected.value.toFixed(2),'-1.42');
  assert.equal(notify(corrected,first),null);
  assert.ok(notify(first,corrected));
  assert.equal(notify(first,undefined,{margin:7,minimum:4}),null);
  assert.ok(!message.snapshot.includes('ALT Under 13.5 @'));
});

test('Matching MAIN and ALT qualify on either side with the group margin and inclusive positive minimum',()=>{
  const [main]=snapshot([tp(14.5,1.7*1.07*1.02),fd(14.5,1.7)]);
  assert.match(valueMessage(notify(main)).snapshot,/FanDuel MAIN Over 14\.5 @ 1\.7000/);
  assert.equal(notify(main,null,{minimum:2,margin:8}),null);
  const [alt]=snapshot([tp(14.5,2,'under'),fd(15.5,1.7),fd(14.5,1.8,'under','alt')]);
  assert.match(valueMessage(notify(alt)).snapshot,/FanDuel ALT Under 14\.5 @ 1\.8000/);
  assert.equal(notify({...main,tpOdds:1.7*1.07},null,{minimum:0,margin:7}),null);
  assert.equal(notify({...main,compatible:false}),null);
  assert.equal(notify({...main,fdLine:15.5}),null);
  assert.equal(notify({...main,superseded:true}),null);
  assert.equal(valueAlertFor({row:main,account:'private',at},defaults),null);
  assert.equal(snapshot([tp(14.5,2),fd(15.5,1.7)]).length,0);
});

test('Use only supported milestones before a matching selection appears; never substitute the other side',()=>{
  const curve = [milestone(9.5,1.25),milestone(14.5,1.6),milestone(19.5,2.3)];
  const [early]=snapshot([...curve,tp(14.5,2)]);
  const first=notify(early);
  assert.ok(first.row.model);
  assert.equal(first.row.fair.toFixed(4),'1.7120');
  assert.equal(notify(early,null,{minimum:2,margin:25}),null);
  assert.equal(notify(early,early),null);
  const [worse]=snapshot([...curve,tp(14.5,2),fd(14.5,1.95,'over','alt')]);
  assert.equal(worse.model,null);
  assert.equal(notify(worse,early),null);
  const [actual]=snapshot([...curve,tp(14.5,2),fd(14.5,1.70,'over','alt')]);
  assert.equal(notify(actual,early),null);
  assert.ok(notify(actual));
  const [main]=snapshot([tp(14.5,2),fd(14.5,1.80)]);
  assert.equal(notify(main,actual),null);
  const [other]=snapshot([...curve,tp(14.5,2),fd(14.5,1.2,'under','alt')]);
  assert.ok(other.model && other.fdOdds===null);
  assert.equal(snapshot([...curve.slice(1),tp(14.5,2)]).length,0);
  assert.equal(snapshot([...curve,tp(24.5,2)]).length,0);
  assert.equal(snapshot([...curve,{...tp(14.5,2),settlement:'regulation'}]).length,0);
  assert.equal(snapshot([...curve,tp(14.5,2),{...curve[0],game_id:'rematch'}]).length,0);
  assert.equal(snapshot([...curve,tp(14.5,2),fd(12.5,1.8),fd(13.5,1.7)]).length,0);
});

import { updateRules, valueDecision } from '../../shared/valueNotifications.mjs';
import { personalize,deliveryFor } from '../src/projects/tipico-phase-2/personal.js';

test('Value rules compose independently without a ceiling or duplicate rounded percentages',()=>{
  const choose=(current,last,raw)=>valueDecision(current,last,2,updateRules(raw));
  assert.ok(choose(2,null,{}));
  assert.ok(!choose(1.99,null,{}));
  assert.ok(choose(0.1,null,{useMinimum:false}));
  assert.ok(!choose(0,null,{useMinimum:false}));
  assert.ok(!choose(1,5,{}));
  assert.ok(choose(-1,5,{decreases:true,drop:6}));
  assert.ok(!choose(4.99,5,{decreases:true,drop:1}));
  assert.ok(choose(4.99,5,{decreases:true,useDrop:false}));
  const cfg={rise:2,useFloor:true,floor:5,useLevels:true,levels:[4,7,2500]};
  assert.ok(!choose(5.5,4,cfg));
  assert.ok(choose(7,5,cfg));
  assert.ok(choose(2500,8,cfg));
  assert.ok(choose(4,3.5,{...cfg,combine:'any'}));
  assert.ok(!choose(4.001,4,{...cfg,combine:'any',rise:0}));
  assert.ok(!choose(10,5,{useRise:false}));
  assert.ok(!choose(6,4.5,{useRise:false,useLevels:true,levels:[4,7]}));
  assert.equal(updateRules({useLevels:true,levels:[]}),null);
  assert.equal(updateRules({zone:'nowhere/x'}),null);
});

test('Missing Under: derive only from the margin-adjusted half-line Over and replace with posted Under',()=>{
  const original=[fd(22.5,1.8),fd(22.5,1.9434,'under'),tp(23.5,1.85,'under'),fd(23.5,2.02,'over','alt')];
  const [r]=snapshot(original);
  assert.ok(r.model.derived);
  assert.ok(Math.abs(1/r.fair + 1/(2.02*1.07)-1)<1e-12);
  assert.equal(snapshot([fd(22.5,1.8),tp(23,2,'under'),fd(23,2.02,'over','alt')]).length,0);
  const [actual]=snapshot([...original,fd(23.5,1.64,'under','alt')]);
  assert.equal(actual.model,null);
  assert.equal(actual.fair,1.64*1.07);
  assert.equal(actual.mainDiff,1);
  assert.match(valueMessage(notify({...r,tpOdds:2.2})).text,/Fair Odds \(Derived\)/);
});

test('Duncan Robinson: retain original gap and put target fair odds and Value in the main fields',()=>{
  // Replay 2026-12-27T18:14:03.238Z, rather than deriving inputs from the expected result.
  const original=[fd(13.5,1+100/118),fd(13.5,1+100/112,'under'),tp(14.5,1.75,'under'),
    milestone(4.5,1.02),milestone(9.5,1+100/340),milestone(14.5,2.16),
    milestone(19.5,4.5),milestone(24.5,11),milestone(29.5,26)];
  const input=project(original);
  const row=personalize(input,defaults).find(r=>r.estimate);
  assert.equal(row.estimate.model.samples,6);
  assert.equal(row.fdLine,13.5);
  assert.equal(row.mainDiff,1);
  assert.equal(row.fair.toFixed(4),'1.7627');
  assert.equal(row.value.toFixed(2),'-0.72');
  assert.equal(row.relevant,false);
  const improved=project(original.map(r=>r.book==='tipico'?{...r,odds:2}:r));
  const estimate=improved.find(r=>r.model);
  assert.equal(deliveryFor({type:'forecast',row:estimate},['new']).type,'new');
  assert.equal(deliveryFor({type:'forecast',row:estimate},['forecast'],{rules:{minimum:100,margin:7}}),null);
  assert.equal(deliveryFor({type:'forecast',row:estimate},['movement']),null);
  const actual=personalize(project([...original,fd(14.5,1.5,'under','alt')]),defaults).find(r=>r.kind==='alt');
  assert.equal(actual.estimate,undefined);
  assert.equal(actual.fair,1.5*1.07);
  assert.equal(actual.mainDiff,1);
});

test('Telegram HTML is short and escaped, marks milestone-only estimates, and uses event-specific buttons',()=>{
  const [source]=snapshot([milestone(9.5,1.25),milestone(14.5,1.6),milestone(19.5,2.3),tp(14.5,2)]);
  const row={...source,player:'Sengun & <Test>',start:'2026-12-28T01:00:00Z',
    fdGame:'36468731',tpGame:'736736810',fdUrl:'https://sportsbook.fanduel.com/basketball/nba/okc-@-hou-36468731',
    tpUrl:'https://sports.tipico.de/de/alle/basketball/usa/nba/event/736736810?t=match&eventPanelMode=2'};
  const message=valueMessage(notify(row));
  assert.match(message.text,/Fair Odds \(Estimated\): <b>1\.7120<\/b>/);
  assert.match(message.text,/Sengun &amp; &lt;Test&gt; – Over 14\.5 Points/);
  assert.doesNotMatch(message.text,/https:|Margin|Milestone|Observed|Settlement|@ /);
  assert.deepEqual(message.keyboard.inline_keyboard[0].map(b=>[b.text,b.style]),[['🔵 FanDuel ↗','primary'],['🔴 Tipico ↗','danger'],['📈 Full History',undefined]]);
  const safe=valueMessage(notify({...row,fdUrl:'https://evil.invalid/',tpUrl:'https://sports.tipico.de/event/123'})).keyboard;
  assert.deepEqual(safe.inline_keyboard[0].map(b=>b.text),['📈 Full History']);
});

test('A rejected photo can fall back to HTML, but transport ambiguity cannot send a duplicate',async()=>{
  const {sendTelegram}=await import('../src/common/telegram.js');
  const config={chat:'-100',token:'fake'};
  const presentation={photo:Buffer.from('mock'),caption:'sample',expired:()=>false};
  const methods=[];
  await sendTelegram(config,'<b>text</b>',null,async(url,init)=>{
    methods.push(url.split('/').at(-1));
    if(methods.length===1) return new Response('invalid',{status:400});
    assert.equal(init.body.get('parse_mode'),'HTML');
    return Response.json({ok:true});
  },presentation);
  assert.deepEqual(methods,['sendPhoto','sendMessage']);
  let attempts=0;
  await assert.rejects(sendTelegram(config,'test',null,async()=>{attempts++;throw Error('timeout');},presentation));
  assert.equal(attempts,1);
});

test('Telegram shows the alert instant to the second and the game start separately in German time',async()=>{
  const {renderValueCard}=await import('../src/projects/tipico-phase-2/valueCard.js');
  const [source]=snapshot([tp(16.5,2),fd(16.5,1.70)]);
  const row={...source,start:'2026-12-29T02:10:00Z'};
  assert.equal(updateRules({zone:'America/New_York'}).zone,'Europe/Berlin');
  for (const last of [null,3.09]) {
    const event={row,last,rules:{zone:'UTC'},at:'2026-12-28T13:06:47.222Z'};
    const first=valueMessage(event);
    const next=valueMessage({...event,at:'2026-12-28T13:06:53.102Z'});
    assert.equal(first.card.alert.stamp,'28.12.2026 · 14:06:47 CET');
    assert.equal(next.card.alert.time,'14:06:53 CET');
    assert.equal(first.card.start,'29.12.2026 · 03:10 CET');
    assert.ok(first.text.includes('Alert · '+first.card.alert.stamp));
    assert.ok(first.text.includes('Game start · '+first.card.start));
    assert.ok(first.snapshot.includes('Observed '+event.at));
    assert.notDeepEqual(await renderValueCard(first.card),await renderValueCard(next.card));
  }
});

test('German time handles summer midnight, the skipped spring hour and the repeated autumn hour',()=>{
  const [source]=snapshot([tp(16.5,2),fd(16.5,1.7)]);
  const card=(at,start)=>valueMessage({at,row:{...source,start}}).card;
  const summer=card('2026-06-30T22:00:05Z',null);
  assert.equal(summer.alert.stamp,'01.07.2026 · 00:00:05 CEST');
  assert.equal(summer.start,'Pending');
  const spring=card('2026-03-29T00:59:59Z','2026-03-29T01:00:00Z');
  assert.equal(spring.alert.time,'01:59:59 CET');
  assert.equal(spring.start,'29.03.2026 · 03:00 CEST');
  const autumn=card('2026-10-25T00:30:00Z','2026-10-25T01:30:00Z');
  assert.equal(autumn.alert.time,'02:30:00 CEST');
  assert.equal(autumn.start,'25.10.2026 · 02:30 CET');
});
