import test from 'node:test';
import assert from 'node:assert/strict';
import { project } from '../src/projects/tipico-phase-2/compare.js';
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
const notify=(row,prior,rules=defaults)=>valueAlertFor({row,prior,at},rules);

test('A short-lived pre-ALT value is evaluated at observation time, before later input corrections',()=>{
  const sample = (over,under,m)=>snapshot([
    tp(13.5,1.85,'under'),fd(12.5,over),fd(12.5,under,'under'),
    milestone(4.5,1.02),milestone(9.5,m),milestone(14.5,2.3),milestone(19.5,5.5),milestone(24.5,14)
  ])[0];
  const first=sample(1+100/102,1.8,1+100/340);
  const corrected=sample(1+100/128,2,1+100/330);
  const message=valueMessage(notify(first));
  assert.match(message.text,/Value \+3\.42% · Mikal Bridges · Under 13\.5/);
  assert.match(message.text,/Tipico MAIN Under 13\.5 @ 1\.8500/);
  assert.match(message.text,/Milestone estimate .*Not a posted price/);
  assert.match(message.text,/Estimated fair odds 1\.7887/);
  assert.match(message.text,/MAIN anchor 12\.5 · Over 1\.9804 \/ Under 1\.8000/);
  assert.ok(message.text.includes(at.toISOString()));
  assert.equal(corrected.value.toFixed(2),'-1.42');
  assert.equal(notify(corrected,first),null);
  assert.ok(notify(first,corrected));
  assert.equal(notify(first,undefined,{margin:7,minimum:4}),null);
  assert.ok(!message.text.includes('ALT Under 13.5 @'));
});

test('Matching MAIN and ALT qualify on either side with the group margin and inclusive positive minimum',()=>{
  const [main]=snapshot([tp(14.5,1.7*1.07*1.02),fd(14.5,1.7)]);
  assert.match(valueMessage(notify(main)).text,/FanDuel MAIN Over 14\.5 @ 1\.7000/);
  assert.equal(notify(main,null,{minimum:2,margin:8}),null);
  const [alt]=snapshot([tp(14.5,2,'under'),fd(15.5,1.7),fd(14.5,1.8,'under','alt')]);
  assert.match(valueMessage(notify(alt)).text,/FanDuel ALT Under 14\.5 @ 1\.8000/);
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
  assert.ok(notify(actual,worse));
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
