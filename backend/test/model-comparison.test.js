import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateCurve } from '../../shared/marketRules.mjs';
import { predict } from '../src/projects/tipico-phase-2/experiment/models.js';
import { selectSamples } from '../src/projects/tipico-phase-2/experiment/source.js';
import { selectRows, summarize, defaultSelection, toCsv } from '../../frontend/src/projects/tipico-phase-2/modelStats.js';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,a+' vs '+b);
const input={main:[17.5,1.9433962264150944,1.819672131147541],
  milestones:[[9.5,1.0625],[14.5,1.425531914893617],[19.5,2.58],[24.5,5.8],[29.5,14]]};
const at=new Date('2026-12-28T13:06:47Z');
const g={teams_key:'a-b',game_name:'A @ B',players:{milesbridges:'Miles Bridges'},cutoff:new Date(+at+3600000),start:new Date(+at+3600000)};
const games=['fanduel','tipico'].map(book=>({...g,book,game_id:book}));
const batch={game_id:'fanduel',player_key:'milesbridges',market:'points',at,line:17.5,
  over_price:input.main[1],under_price:input.main[2],milestones:input.milestones,alts:[[16.5,'over',1.8]]};
const price={game_id:'tipico',player_key:'milesbridges',market:'points',side:'over',line:16.5,odds:1.9,at:new Date(+at-1000)};

test('Current reuses logit interpolation without ALT shortcuts; only Complete sees distant milestones',()=>{
  const first=predict({...input,opposite:99},16.5,'over');
  close(first[0],estimateCurve(input,16.5,'over',7).fair);
  close(first[0],1.8430497777154113);
  const second=predict({...input,milestones:[...input.milestones.slice(0,-1),[29.5,35]]},16.5,'over');
  close(first[0],second[0]);
  close(first[1],second[1]);
  assert.notEqual(first[2],second[2]);
  const under=predict({...input,opposite:1.01},16.5,'under');
  first.forEach((v,i)=>close(1/v+1/under[i],1));
});

test('Quadratic fits recover a known logit curve independently of ALT labels',()=>{
  const logit=x=>0.4-0.16*(x-16.5)-0.003*(x-16.5)**2;
  const p=x=>1/(1+Math.exp(-logit(x)));
  const milestones=[4.5,9.5,14.5,19.5,24.5,29.5].map(x=>[x,1/(p(x)*1.07)]);
  const main=[17.5,1/p(17.5),1/(1-p(17.5))];
  const [,local,complete]=predict({milestones,main},16.5,'over');
  close(local,1/p(16.5));close(complete,1/p(16.5));
});

test('No extrapolation or exact-line shortcuts, and missing inputs are not scored as zero',()=>{
  assert.deepEqual(predict(input,14.5,'over'),Array(3).fill('direct'));
  assert.deepEqual(predict(input,17.5,'over'),Array(3).fill('direct'));
  assert.deepEqual(predict(input,16,'over'),Array(3).fill('unsupported'));
  assert.deepEqual(predict(input,31.5,'over'),Array(3).fill('support'));
  assert.deepEqual(predict({...input,milestones:[]},16.5,'over'),Array(3).fill('sparse'));
  const sparse=predict({...input,milestones:input.milestones.slice(0,3)},16.5,'over');
  assert.equal(sparse[1],'neighbors');assert.ok(Number.isFinite(sparse[0]) && Number.isFinite(sparse[2]));
  assert.deepEqual(predict({...input,milestones:[[1.5,2],[5.5,1.8],[19.5,3]]},16.5,'over'),Array(3).fill('inconsistent'));
});

test('One prediction per line, both ALT sides masked, no lookahead or rematch mixing',()=>{
  const later={...batch,at:new Date(+at+3000),alts:[[16.5,'over',5]]};
  const earlier={...batch,alts:[[16.5,'over',1.8],[16.5,'under',1.98],[14.5,'over',2],[17.5,'over',1.7]]};
  const result=selectSamples(games,[later,earlier],[price,{...price,at:new Date(+at+5000),odds:4}]);
  assert.equal(result.length,2);
  const original=result.find(r=>r.side==='over');
  assert.equal(original.alt,1.8);assert.equal(original.tp.odds,1.9);
  assert.equal(result.find(r=>r.side==='under').tp,null);
  const [alternate]=selectSamples(games,[{...batch,alts:[[16.5,'over',10]]}],[]);
  assert.deepEqual(alternate.models,original.models);
  assert.notEqual(original.actual,alternate.actual);
  assert.equal(selectSamples(games,[{...batch,at:g.cutoff}],[]).length,0);
  for (const quotes of [[{...price,at:new Date(+at+1)}],[{...price,at:new Date(+at-600000)}],
    [price,{...price,at,odds:null}],[{...price,line:15.5}],[{...price,market:'assists'}]]) {
    assert.equal(selectSamples(games,[batch],quotes)[0].tp,null);
  }
  assert.equal(selectSamples([...games,{...games[1],game_id:'other'}],[batch],[price])[0].tp,null);
});

test('Common set, coverage, deviation, Value points and false positives have separate denominators',()=>{
  const sample={...selectSamples(games,[batch],[price])[0],actual:2,models:[1.8,2,2.1]};
  const missed={...sample,target:15.5,models:[2.2,2,2],tp:{...price,odds:2.1}};
  const input=[sample,missed,{...sample,target:25.5,models:[1.7,'neighbors',2]}];
  const rows=selectRows(input,defaultSelection);
  const report=summarize(rows,2);
  assert.equal(report.targets,2);
  assert.equal(report.available[0].n,3);
  assert.equal(report.missing[1].neighbors,1);
  const m=report.common[0];
  close(m.total/m.n,10);close(m.max,10);
  assert.equal(m.falsePositive,1);assert.equal(m.positive,1);
  assert.equal(m.falseSignals,1);assert.equal(m.missed,1);
  close(m.valueError,(1.9/1.8-1.9/2+2.1/2-2.1/2.2)*100);
  assert.equal(selectRows(input,{...defaultSelection,side:'under'}).length,0);
  const [proxy]=selectRows(input,{...defaultSelection,side:'proxy'});
  assert.equal(proxy.tp,null);
  close(1/proxy.models[0]+1/sample.models[0],1);
  assert.equal(selectRows(input,{...defaultSelection,query:'NO_MATCH'}).length,0);
  const csv=toCsv([{...sample,player:'=example'}],7);
  assert.ok(csv.includes("'=example") && csv.includes('Benchmark fair'));
});
