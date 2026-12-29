import {useState} from 'react';
import {parseCuts,validCuts} from '../../../../shared/research.mjs';
import {defaultAnalysis,diagnose,distribution,models,summarize,worstError} from './modelStats.js';

export function loadAnalysis(key) {
  try {
    const saved=JSON.parse(localStorage.getItem(key));
    if (saved && validCuts(saved.oddsCuts) && validCuts(saved.errorCuts) &&
        Number.isFinite(saved.margin) && saved.margin>=0) return saved;
  } catch { /* Use defaults when local settings are unavailable. */ }
  return defaultAnalysis;
}

export function AnalysisSettings({settings,onApply}) {
  const [message,setMessage]=useState('');
  function apply(e) {
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    try {
      onApply({margin:Number(data.get('margin')),oddsCuts:parseCuts(data.get('odds')),errorCuts:parseCuts(data.get('errors'))});
      setMessage('Applied to this experiment only.');
    } catch (e) {setMessage(e.message);}
  }
  return <details className="mc-method">
    <summary>Analysis settings · margin and intervals</summary>
    <p>Enter increasing boundaries. Each lower bound is included. The last range stays open. Settings apply to all three models on this device, not to production.</p>
    <form key={JSON.stringify(settings)} onSubmit={apply}>
      <div className="mc-controls">
        <label>Research margin (%)<input name="margin" type="number" min="0" step="any" required defaultValue={settings.margin}/></label>
        <label>Benchmark odds boundaries<input name="odds" required defaultValue={settings.oddsCuts.join(', ')}/></label>
        <label>Error boundaries (%)<input name="errors" required defaultValue={settings.errorCuts.join(', ')}/></label>
      </div>
      <button>Apply settings</button> <button type="button" onClick={()=>{onApply(defaultAnalysis);setMessage('Defaults restored.');}}>Use defaults</button>
      <p role="status">{message}</p>
    </form>
  </details>;
}

const fmt=n=>n.toLocaleString('en-US');
const pct=n=>Number.isFinite(n)?n.toFixed(2)+'%':'—';
export function AnalysisPanels({rows,cuts}) {
  const common=rows.filter(r=>r.common);
  const n=common.length;
  const paired=summarize(common.filter(r=>r.tp),2);
  const bins=distribution(common,cuts);
  const [only,setOnly]=useState('');
  const worst=common.toSorted((a,b)=>worstError(b)-worstError(a)).slice(0,5);
  const frequent=new Map();
  const large=common.filter(r=>worstError(r)>=10);
  for(const r of large) for(const note of diagnose(r)) frequent.set(note,(frequent.get(note)??0)+1);
  return <>
    <div className="mc-block">
      <h3>Tipico subset · {paired.targets} lines in {paired.games} games</h3>
      <p>{paired.players} players · {paired.common[0].n} selections. A false signal predicts at least +2% but the same-time ALT benchmark is below +2%. This check always uses 2%, independently of your cutoff.</p>
      <div className="mc-table"><table>
        <thead><tr><th>Model</th><th>Mean error</th><th>Predicted ≥ 2%</th><th>False signals</th><th>False rate</th></tr></thead>
        <tbody>{paired.common.map((m,i)=><tr key={i}><th>{models[i]}</th><td>{pct(m.total/m.n)}</td><td>{m.signals}</td>
          <td>{m.falseSignals}</td><td>{pct(100*m.falseSignals/m.signals)}</td></tr>)}</tbody>
      </table></div>
    </div>
    <div className="mc-block">
      <div className="mc-heading"><h3>Error distribution</h3>
        <label>Compare<select value={only} onChange={e=>setOnly(e.target.value)}>
          <option value="">All three models</option>{models.map(m=><option key={m}>{m}</option>)}
        </select></label></div>
      <p>Count and share of {fmt(n)} common selections. Each observation counts once per model.</p>
      <div className="mc-table"><table>
        <thead><tr><th>Absolute error</th>{models.map(m=>(!only||only===m)&&<th key={m}>{m}</th>)}</tr></thead>
        <tbody>{bins.map(b=><tr key={b.label}><th>{b.label}</th>{b.counts.map((c,i)=>
          (!only||only===models[i])&&<td key={i}>{fmt(c)} · {pct(100*c/n)}</td>)}</tr>)}</tbody>
      </table></div>
    </div>
    <div className="mc-block">
      <h3>Outlier review · {fmt(large.length)} at 10% or more</h3>
      <p>Largest errors across models. Flags describe the inputs, not proven causes. A selection may have several flags.</p>
      {[...frequent].map(([flag,count])=><small key={flag}>{fmt(count)} · {flag}</small>)}
      {worst.map((r,index)=><details key={index} className="mc-sample"><summary>
        <strong>{r.player} · {r.side} {r.target}</strong><span>{r.game}</span><span>MAIN {r.main[0]}</span><span>{pct(worstError(r))}</span></summary>
        <p>{r.market} · {r.at} · Benchmark {r.actual.toFixed(4)} · {r.models.map((v,i)=>models[i]+' '+v.toFixed(4)).join(' / ')}</p>
        <p>{diagnose(r).join(' ')||'Review the price ladder and timing.'} ALT @ {r.alt.toFixed(4)} · {r.milestones.map(([x,v])=>(x+0.5)+'+ @ '+v.toFixed(4)).join(' · ')}</p>
      </details>)}
    </div>
  </>;
}
