import { valuePercent, meets } from '../../../../shared/marketRules.mjs';

export const models=['Current','Local','Complete'];
export const failures={
  sparse:'Fewer than 3 milestones',neighbors:'Missing two on either side',main:'Missing two-sided MAIN',
  support:'Outside usable interval',inconsistent:'Inconsistent prices',unstable:'Unstable fit',
  unsupported:'Unsupported market',direct:'Direct equivalent'
};
export const markets={points:'Player Points'};
export const oddsBands=['< 1.50','1.50 – < 2','2 – < 3','3 – < 5','5+'];
export const distances=['≤ 1 pt','> 1 – 2 pts','> 2 – 4 pts','> 4 – 6 pts','> 6 pts'];
export const defaultSelection={side:'posted',odds:'',gap:'',query:'',matched:false};
export const errorPct=(estimate,actual)=>Math.abs(estimate/actual-1)*100;
const inverse=price=>Number.isFinite(price)?1/(1-1/price):price;
const normalize=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');

export function selectRows(samples,selection) {
  const {side,odds,gap,query,matched}=selection;
  const q=normalize(query.trim());
  const result=[];
  for (const sample of samples) {
    if (side==='proxy' ? sample.side!=='over' : side!=='posted' && side!==sample.side) continue;
    if (q && !normalize(sample.player+' '+sample.game).includes(q)) continue;
    // This diagnostic is never part of the posted-price score or sample goal.
    const r=side==='proxy' ? {...sample,side:'proxy',models:sample.models.map(inverse),
      actual:inverse(sample.actual),tp:sample.proxyTip} : sample;
    if (matched && !r.tp) continue;
    const x=r.actual, d=Math.abs(r.target-r.main[0]);
    const band=oddsBands[x<1.5?0:x<2?1:x<3?2:x<5?3:4];
    const distance=distances[d<=1?0:d<=2?1:d<=4?2:d<=6?3:4];
    if ((odds && band!==odds) || (gap && gap!==distance)) continue;
    result.push({...r,band,distance,common:r.models.every(Number.isFinite)});
  }
  return result;
}

function blank(){
  return {n:0,total:0,max:0,valueN:0,valueError:0,positive:0,falsePositive:0,
    signals:0,falseSignals:0,missed:0,actualSignals:0};
}

function add(m,price,row,minimum) {
  const error=errorPct(price,row.actual);
  m.n++;m.total+=error;m.max=Math.max(m.max,error);
  if (!row.tp) return;
  const predicted=valuePercent(row.tp.odds,price);
  const actual=valuePercent(row.tp.odds,row.actual);
  m.valueN++;m.valueError+=Math.abs(predicted-actual);
  if (predicted>0) {
    m.positive++;
    if (actual<=0) m.falsePositive++;
  }
  const signal=meets(predicted,minimum), confirmed=meets(actual,minimum);
  if (signal) m.signals++;
  if (confirmed) m.actualSignals++;
  if (signal && !confirmed) m.falseSignals++;
  if (!signal && confirmed) m.missed++;
}

const groupKeys=['side','band','distance','market','player'];
export function summarize(rows,minimum=2) {
  const common=models.map(blank),available=models.map(blank),missing=models.map(()=>({}));
  const groups=Object.fromEntries(groupKeys.map(key=>[key,new Map()]));
  const players=new Set(),games=new Set(),targets=new Set();
  for (const r of rows) {
    r.models.forEach((price,i)=>{
      if (Number.isFinite(price)) add(available[i],price,r,minimum);
      else missing[i][price]=(missing[i][price]??0)+1;
    });
    if (!r.common) continue;
    players.add(r.playerKey);games.add(r.gameId);
    targets.add([r.gameId,r.playerKey,r.market,r.target].join('|'));
    r.models.forEach((price,i)=>add(common[i],price,r,minimum));
    for (const key of groupKeys) {
      const group=groups[key], k=r[key];
      if (!group.has(k)) group.set(k,models.map(blank));
      const scores=group.get(k);
      r.models.forEach((price,i)=>add(scores[i],price,r,minimum));
    }
  }
  return {common,available,missing,groups,players:players.size,games:games.size,targets:targets.size};
}

export const worstError=r=>Math.max(...r.models.filter(Number.isFinite).map(v=>errorPct(v,r.actual)),-1);
export function toCsv(rows,margin) {
  const headers=['Game ID','Game','Player','Market','Time UTC','Side','Target','MAIN line','MAIN Over','MAIN Under',
    'Milestones (Over line, odds)','Margin %','Held-out ALT side','Held-out raw ALT','Benchmark fair','Tipico game ID',
    'Tipico check UTC','Tipico price observed UTC','Tipico odds','Benchmark Value %','Common sample',
    ...models.flatMap(m=>[m+' fair',m+' abs error %',m+' Value %',m+' Value error pp',m+' status'])];
  const escape=v=>{
    const s=typeof v==='string' && /^[\s]*[=+@-]/.test(v)?"'"+v:String(v??'');
    return '"'+s.replaceAll('"','""')+'"';
  };
  const data=rows.map(r=>{
    const actual=valuePercent(r.tp?.odds,r.actual);
    return [r.gameId,r.game,r.player,r.market,r.at,r.side,r.target,...r.main,JSON.stringify(r.milestones),margin,
      r.side==='proxy'?'over':r.side,r.alt,r.actual,r.tp?.game,r.tp?.at,r.tp?.priceAt,r.tp?.odds,actual,r.common,
      ...r.models.flatMap(v=>{
        if (!Number.isFinite(v)) return ['','','','',failures[v]];
        const value=valuePercent(r.tp?.odds,v);
        return [v,errorPct(v,r.actual),value,value==null?null:value-actual,'Scored'];
      })];
  });
  return [headers,...data].map(row=>row.map(escape).join(',')).join('\r\n');
}
