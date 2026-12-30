import {useEffect,useState} from 'react';
import {phase} from './api.js';
import {odds,precise} from './tools.js';
import {MarketHistory} from './MarketHistory.jsx';
import './fullHistory.css';

const clock=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',timeZoneName:'short',hourCycle:'h23',
  day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const stamp=t=>clock.format(new Date(t));
const axisTime=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
const colors={fdLine:'#2259ce',over:'#087960',under:'#bd5718'};
const labels={fdLine:'MAIN line',over:'Over',under:'Under'};
const format=(key,n)=>key==='fdLine'?String(n):odds(n);

// Prices are step functions. A missing price breaks the stroke rather
// than suggesting that the selection was available across a withdrawal.
function Series({rows,fields,selected,choose}) {
  const values=rows.flatMap(r=>fields.map(k=>r[k])).filter(Number.isFinite);
  const high=Math.max(...values),low=Math.min(...values);
  const first=Date.parse(rows[0].changedAt),span=Date.parse(rows.at(-1).changedAt)-first;
  const x=i=>span?4+592*(Date.parse(rows[i].changedAt)-first)/span:300;
  const y=v=>high===low?65:117-104*(v-low)/(high-low);
  const chosen=rows[selected];
  function path(k) {
    let connected=false,result='';
    rows.forEach((r,i)=>{
      if(connected) result+=' H'+x(i);
      if(Number.isFinite(r[k])) result+=connected?' V'+y(r[k]):' M'+x(i)+' '+y(r[k]);
      connected=Number.isFinite(r[k]);
    });
    return result;
  }
  function inspect(e) {
    const rect=e.currentTarget.getBoundingClientRect();
    const pos=(e.clientX-rect.left)*600/rect.width;
    let nearest=0;
    rows.forEach((_,i)=>{if(Math.abs(x(i)-pos)<Math.abs(x(nearest)-pos))nearest=i;});
    choose(nearest);
  }
  const tick=n=>fields[0]==='fdLine'?String(n):n.toFixed(2);
  return <section className="fh-series">
    <div className="fh-values">{fields.map(k=><span key={k} style={{color:colors[k]}}>{labels[k]} <b>{format(k,chosen[k])}</b></span>)}</div>
    {values.length?<div className="fh-axis">
      <small>{tick(high)}</small><small>{high!==low?tick(low):''}</small>
      <svg role="img" aria-label={fields.map(k=>labels[k]).join(' and ')+' history'} viewBox="0 0 600 130"
        preserveAspectRatio="none" onPointerDown={inspect} onPointerMove={e=>{if(e.pointerType==='mouse'||e.buttons)inspect(e);}}>
        {[13,65,117].map(v=><path key={v} d={'M0 '+v+'H600'} stroke="#dae4ef" strokeDasharray="4 4"/>)}
        <path stroke="#97adc9" d={'M'+x(selected)+' 0V130'}/>
        {fields.map(k=><g key={k} fill={colors[k]}>
          <path d={path(k)} stroke={colors[k]} strokeWidth="2.5" fill="none" vectorEffect="non-scaling-stroke"/>
          {rows.map((r,i)=>Number.isFinite(r[k]) && <circle key={i} cx={x(i)} cy={y(r[k])} r={i===selected?5:2}>
            <title>{stamp(r.changedAt)+' · '+labels[k]+' '+format(k,r[k])}</title></circle>)}
        </g>)}
      </svg>
      <div className="fh-scale"><small>{axisTime.format(first)}</small>
        {span>0&&<small>{axisTime.format(first+span)}</small>}</div>
    </div>:<small>No posted prices for this side.</small>}
  </section>;
}

export function HistoryGraph({rows,side}) {
  const [focus,setFocus]=useState(null);
  const [direction,setDirection]=useState(side);
  if(!rows.length)return <p>No recorded pre-match MAIN prices.</p>;
  const index=focus==null?rows.length-1:Math.min(focus,rows.length-1);
  const fields=['over','under'].includes(direction)?[direction]:['over','under'];
  const choice=i=>setFocus(i===rows.length-1?null:i);
  return <>
    <div className="fh-controls">
      <div className="p2-filters">{['both','over','under'].map(k=>
        <button key={k} aria-pressed={direction===k} onClick={()=>setDirection(k)}>{k==='both'?'Both sides':labels[k]}</button>)}</div>
      <small>{rows.length} observations · German time</small>
    </div>
    <div className="fh-charts">
      <Series fields={['fdLine']} rows={rows} selected={index} choose={choice}/>
      <Series fields={fields} rows={rows} selected={index} choose={choice}/>
    </div>
    <div className="fh-inspect">
      <div className="fh-controls">
        <button disabled={index===0} aria-label="Previous observation" onClick={()=>choice(index-1)}>←</button>
        <strong aria-live="polite" title={precise(rows[index].changedAt)}>{stamp(rows[index].changedAt)}</strong>
        <button disabled={index===rows.length-1} aria-label="Next observation" onClick={()=>choice(index+1)}>→</button>
      </div>
      {rows.length>1&&<input aria-label="Observation" type="range" min="0" max={rows.length-1} value={index} onChange={e=>choice(Number(e.target.value))}/>}
      <small>Choose a point or time to inspect the line and available odds.</small>
    </div>
    <div className="fh-table"><table>
      <thead><tr><th>FD History</th><th>Line</th><th>Over odds</th><th>Under odds</th></tr></thead>
      <tbody>{rows.map((r,i)=>{
        const delta=i?r.fdLine-rows[i-1].fdLine:0;
        const gone=r.over==null && r.under==null;
        const start=i===0?(r.openingKnown?'Open':'First seen'):'';
        const label=[start,r.type==='suspended'?'Paused':r.type==='resumed'?'Resumed':gone?'Withdrawn':i===rows.length-1?'Latest':''].filter(Boolean).join(' · ');
        return <tr key={r.changedAt} aria-selected={i===index} onClick={()=>choice(i)}>
          <td><button className="fh-time" title={precise(r.changedAt)}>{stamp(r.changedAt)}</button>{label&&<small>{label}</small>}</td>
          <td>{r.fdLine} {delta!==0&&<b className={delta>0?'p2-green':'p2-red'}>{delta>0?'↑':'↓'}</b>}</td>
          <td className={direction==='over'?'fh-side':''}>{odds(r.over)}</td>
          <td className={direction==='under'?'fh-side':''}>{odds(r.under)}</td>
        </tr>;
      })}</tbody>
    </table></div>
  </>;
}

export default function FullHistory({params}) {
  const game=params.get('game'),player=params.get('playerKey'),market=params.get('market')||'points';
  const side=['over','under'].includes(params.get('side'))?params.get('side'):'both';
  const [data,setData]=useState(null),[error,setError]=useState('');
  const [version,reload]=useState(0);
  useEffect(()=>{
    const ctrl=new AbortController();
    phase('/line-history?'+new URLSearchParams({game,player,market}),undefined,ctrl.signal).then(info=>{
      if(!ctrl.signal.aborted){setData(info);setError('');}
    }).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});
    return ()=>ctrl.abort();
  },[game,player,market,version]);
  useEffect(()=>{
    const timer=setInterval(()=>{if(!document.hidden)reload(v=>v+1);},30000);
    return ()=>clearInterval(timer);
  },[]);
  const graph=data&&<HistoryGraph rows={data.timeline} side={side}/>;
  return <section className="p2 fh-page">
    <div className="p2-line"><a href="/tipico-phase-2?view=history">← Phase 2 history</a>
      <button onClick={()=>reload(v=>v+1)}>Refresh</button></div>
    <div className="p2-eyebrow">PHASE 2 / FULL HISTORY</div>
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p role="status">Loading FanDuel history…</p>}
    {data&&<>
      <h2>{data.player} · {data.market}</h2><p>{data.game} · FanDuel #{game}</p>
      <div className="fh-body">
        {market==='points'?<MarketHistory row={{fdGame:game,playerKey:player}} board={{activity:[{key:version}]}} main={data.timeline}>
          {graph}
        </MarketHistory>:graph}
      </div>
    </>}
  </section>;
}
