import { memo, useEffect, useMemo, useState } from 'react';
import { phase } from './api.js';
import { odds, signed, precise } from './tools.js';
import { valuePercent } from '../../../../shared/marketRules.mjs';
import { defaultSelection, distances, errorPct, failures, markets, models, reprice, diagnose, originalAnalysis,
  selectRows, summarize, toCsv, worstError } from './modelStats.js';
import { ranges } from '../../../../shared/research.mjs';
import {AnalysisPanels,AnalysisSettings,loadAnalysis} from './ResearchPanels.jsx';
import './modelComparison.css';

const integer=n=>n.toLocaleString('en-US');
const percent=n=>Number.isFinite(n)?n.toFixed(2)+'%':'—';
const ratio=(a,b)=>b?integer(a)+' / '+integer(b)+' · '+percent(100*a/b):'—';
const sides={posted:'All posted sides',over:'Over',under:'Under',proxy:'Under proxy'};
const labels={side:'Side',band:'Benchmark odds',distance:'Distance from MAIN',market:'Market',player:'Player'};
const names=['Two-point logit','Four nearby milestones','All milestones'];
const goal=1000;

function Selector({label,value,options,onChange}) {
  return <label>{label}<select aria-label={label} value={value} onChange={e=>onChange(e.target.value)}>
    {options.map(([v,text])=><option key={v} value={v}>{text}</option>)}
  </select></label>;
}

function Breakdown({groups,oddsBands,settings,extended}) {
  const [key,choose]=useState('side');
  const group=groups[key];
  const keys=key==='band'?oddsBands:key==='distance'?(settings.distances??distances):key==='market'&&extended?Object.keys(markets):key==='side'?
    (group.has('proxy')?['proxy']:['over','under']):[...group.keys()].sort((a,b)=>group.get(b)[0].n-group.get(a)[0].n);
  return <div className="mc-block">
    <div className="mc-heading"><h3>Where does each model perform best?</h3>
      <Selector label="Break down by" value={key} options={Object.entries(labels)} onChange={choose}/>
    </div>
    <p>Mean absolute percentage error on the same lines. Lower is better. Small samples can be misleading.</p>
    <div className="mc-table"><table>
      <thead><tr><th>{labels[key]}</th><th>Lines</th>{models.map(n=><th key={n}>{n}</th>)}</tr></thead>
      <tbody>{keys.map(k=>{
        const values=group.get(k)??[];
        const best=Math.min(...values.map(m=>m.total/m.n));
        return <tr key={k}><th>{key==='side'?sides[k]:key==='market'?markets[k]??k:k}</th>
          <td>{integer(values[0]?.n??0)}</td>
          {models.map((name,i)=>{
            const mean=values[i]?values[i].total/values[i].n:null;
            return <td className={mean===best?'mc-best':''} key={name}>{percent(mean)}</td>;
          })}</tr>;
      })}</tbody>
    </table></div>
  </div>;
}

function Summary({stats,rows,minimum,settings,extended}) {
  const {common,available,missing}=stats;
  const n=common[0].n;
  const maxMean=Math.max(...common.map(m=>m.total/m.n));
  return <>
    <div className="mc-counts">
      <strong>{integer(n)} comparable selections</strong>
      <span>{integer(stats.targets)} distinct lines</span><span>{integer(stats.players)} players</span>
      <span>{integer(stats.games)} games</span><span>{integer(common[0].valueN)} Tipico matches</span>
    </div>
    <div className="mc-cards">{common.map((m,i)=>
      <section key={models[i]} className={'mc-model mc-m'+i}>
        <h3>{models[i]}</h3><small>{names[i]}</small>
        <b>{percent(m.total/m.n)}</b>
        <small>Mean absolute % error</small>
        <div className="mc-track"><i style={{width:(n && maxMean?100*m.total/m.n/maxMean:0)+'%'}}/></div>
        <div>Max error <strong>{n?percent(m.max):'—'}</strong></div>
      </section>)}</div>
    {!n && <p className="mc-notice">No three-way comparison is available for this selection. Missing results are not counted as zero.</p>}
    <Breakdown groups={stats.groups} settings={settings} extended={extended} oddsBands={ranges(settings.oddsCuts)}/>
    {extended&&<AnalysisPanels rows={rows} cuts={settings.errorCuts}/>}
    <div className="mc-block">
      <h3>Value accuracy</h3>
      <p>{integer(common[0].valueN)} common selections with a matching Tipico MAIN price. Small samples are not reliable evidence of profitability. Only the last confirmed price at or before the FanDuel read, less than 10 minutes old, is used.</p>
      <div className="mc-table mc-metrics"><table>
        <thead><tr><th>Model</th><th>Mean |Δ Value|</th><th>False positive / positive</th>
          <th>False / predicted ≥ {minimum}%</th><th>Missed / actual ≥ {minimum}%</th></tr></thead>
        <tbody>{common.map((m,i)=><tr key={models[i]}><th>{models[i]}</th>
          <td data-label="Mean |Δ Value|">{m.valueN?(m.valueError/m.valueN).toFixed(2)+' pp':'—'}</td>
          <td data-label="False positive / positive">{ratio(m.falsePositive,m.positive)}</td><td data-label={`False / predicted ≥ ${minimum}%`}>{ratio(m.falseSignals,m.signals)}</td>
          <td data-label={`Missed / actual ≥ ${minimum}%`}>{ratio(m.missed,m.actualSignals)}</td></tr>)}</tbody>
      </table></div>
      <small>pp = percentage points. False positive: predicted Value &gt; 0 but benchmark Value ≤ 0. The last two columns use your experiment cutoff. A zero denominator is shown as —.</small>
    </div>
    <div className="mc-block">
      <h3>Coverage &amp; insufficient data</h3>
      <p>All {integer(rows.length)} eligible targets in this filter, including cases where one or more models could not estimate.</p>
      <div className="mc-table mc-metrics"><table>
        <thead><tr><th>Model</th><th>Scored</th><th>Coverage</th><th>Skipped</th><th>Mean error on own sample</th></tr></thead>
        <tbody>{available.map((m,i)=><tr key={models[i]}><th>{models[i]}</th>
          <td data-label="Scored">{integer(m.n)}</td><td data-label="Coverage">{percent(100*m.n/rows.length)}</td>
          <td data-label="Skipped">{integer(rows.length-m.n)}</td><td data-label="Mean error on own sample">{percent(m.total/m.n)}</td></tr>)}</tbody>
      </table></div>
      {missing.map((reasons,i)=><small key={i}><strong>{models[i]}: </strong>
        {Object.entries(reasons).map(([key,n])=>failures[key]+': '+integer(n)).join(' · ') || 'No exclusions'}</small>)}
    </div>
  </>;
}

function Sample({sample:r,extended}) {
  const ref=valuePercent(r.tp?.odds,r.actual);
  return <details className="mc-sample">
    <summary><strong>{r.player} · {sides[r.side]} {r.target}</strong>
      <span>{r.game}</span><span>{r.common?'All three scored':'Incomplete'}</span>
      <span>Benchmark {odds(r.actual)}</span></summary>
    <small>{markets[r.market]??r.market} · {precise(r.at)} · FanDuel event {r.gameId}</small>
    <p>MAIN {r.main[0]} · Over {odds(r.main[1])} / Under {odds(r.main[2])}<br/>
      Milestones: {r.milestones.map(([x,o])=>(x+0.5)+'+ @ '+odds(o)).join(' · ') || 'None'}<br/>
      Held-out ALT {r.side==='proxy'?'Over':sides[r.side]} {r.target} @ {odds(r.alt)}
      {r.side==='proxy'?' · Under is implied, not posted.':''}</p>
    {extended && diagnose(r).length>0 && <p>{diagnose(r).join(" ")}</p>}
    {r.tp?<p>Tipico MAIN {r.target} @ {odds(r.tp.odds)} · Checked {precise(r.tp.at)} · Benchmark Value {signed(ref,2)}%</p>:
      <small>No recent matching Tipico price. Excluded from Value statistics.</small>}
    <div className="mc-table"><table><thead><tr><th>Model</th><th>Fair odds</th><th>Absolute error</th><th>Value</th></tr></thead>
      <tbody>{r.models.map((v,i)=><tr key={i}><th>{models[i]}</th>
        {Number.isFinite(v)?<><td>{odds(v)}</td><td>{percent(errorPct(v,r.actual))}</td>
          <td>{r.tp?signed(valuePercent(r.tp.odds,v),2)+'%':'—'}</td></>:<td colSpan="3">{failures[v]}</td>}</tr>)}</tbody>
    </table></div>
  </details>;
}

function Evidence({rows,margin,extended}) {
  const [scope,setScope]=useState('common');
  const [sort,setSort]=useState('recent');
  const [page,setPage]=useState(0);
  const results=useMemo(()=>{
    const selected=rows.filter(r=>scope==='all' || (scope==='common'?r.common:!r.common));
    if (sort==='error') selected.sort((a,b)=>worstError(b)-worstError(a));
    return selected;
  },[rows,sort,scope]);
  useEffect(()=>setPage(0),[results]);
  function download(){
    const url=URL.createObjectURL(new Blob(['\uFEFF',toCsv(results,margin,extended)],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url;link.download='model-comparison-'+scope+'.csv';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <div className="mc-block">
    <div className="mc-heading"><h3>Inspect observations · {integer(results.length)}</h3>
      <button onClick={download} disabled={!results.length}>Export CSV</button></div>
    <div className="mc-controls">
      <Selector label="Show" value={scope} onChange={setScope} options={Object.entries({common:'All three scored',missing:'Incomplete only',all:'All observations'})}/>
      <Selector label="Order" value={sort} onChange={setSort} options={Object.entries({recent:'Newest first',error:'Largest error first'})}/>
    </div>
    {results.slice(page*15,page*15+15).map(r=><Sample extended={extended} key={[r.gameId,r.playerKey,r.market,r.side,r.target].join(':')} sample={r}/>)}
    {!results.length && <p>No observations in this selection.</p>}
    {results.length>15 && <div className="mc-pager">
      <button onClick={()=>setPage(page-1)} disabled={!page}>Previous</button>
      <span>Page {page+1} of {Math.ceil(results.length/15)}</span>
      <button onClick={()=>setPage(page+1)} disabled={(page+1)*15>=results.length}>Next</button>
    </div>}
  </div>;
}

function Method({margin}) {
  return <details className="mc-method">
    <summary>How the experiment works</summary>
    <p>NBA player props · pre-match only. We use eligible FanDuel ALT lines as test targets even when no Tipico price is available. Use “Only matching Tipico lines” for the smaller paired sample. A selection is a game, player, market, side and threshold. A distinct line counts both sides once. MAIN and exact milestone equivalents are excluded as targets. No ALT price, including the opposite side, enters any estimator.</p>
    <p>All three models use the same FanDuel observation time and {margin}% margin. We require a two-sided MAIN and a simultaneous record of all open milestone inputs. For repeated observations we prefer four surrounding milestones, then Tipico coverage, then the earliest observation. Neither the result nor the error is used to select it.</p>
    <p><strong>Current</strong> uses production logit interpolation with its consistent MAIN anchor. <strong>Local</strong> uses two milestones below and two above. <strong>Complete</strong> uses the full ladder. Both experimental models add the normalized MAIN and fit a quadratic to log-odds with weight 1 / (1 + distance in points).</p>
    <p>Milestone Over probability = 1 / (odds × {1+margin/100}). MAIN Over probability = Under odds / (Over odds + Under odds). The benchmark is the withheld ALT × {1+margin/100}. Errors are |estimate / benchmark − 1| × 100. Value is (Tipico / fair odds − 1) × 100.</p>
    <p>Same-time price reconstruction is not a forecast of future prices or realized profit. The existing Accuracy tab separately tracks later ALT publication. Only markets with numerical ALT lines and milestones can enter the comparison.</p>
  </details>;
}

function ModelComparison({admin,account,extended}) {
  const key='research-analysis:'+account;
  const [settings,configure]=useState(()=>extended?loadAnalysis(key):originalAnalysis);
  const oddsBands=ranges(settings.oddsCuts);
  const apply=next=>{
    localStorage.setItem(key,JSON.stringify(next));
    configure(next);
    setFilters(f=>({...f,odds:''}));
  };
  const [report,setReport]=useState(null);
  const [filters,setFilters]=useState(defaultSelection);
  const [cutoff,setCutoff]=useState('2');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(true);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setBusy(true);setError('');
    phase('/model-comparison',attempt && admin?{}:undefined,controller.signal)
      .then(data=>{if(!controller.signal.aborted)setReport(data);})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);})
      .finally(()=>{if(!controller.signal.aborted)setBusy(false);});
    return ()=>controller.abort();
  },[attempt,admin]);
  const samples=useMemo(()=>report?reprice(report.samples,settings.margin):[],[report,settings.margin]);
  const summary=useMemo(()=>{
    if (!report) return null;
    const posted=selectRows(samples,defaultSelection);
    const count=new Set(posted.filter(r=>r.common).map(r=>[r.gameId,r.playerKey,r.market,r.target].join(':'))).size;
    return {count,under:posted.filter(r=>r.side==='under').length};
  },[report,samples]);
  const rows=useMemo(()=>selectRows(samples,filters,settings.oddsCuts,extended),[samples,filters,settings.oddsCuts,extended]);
  const minimum=Number.isFinite(+cutoff) && +cutoff>=0 && cutoff!=='' ? +cutoff : 2;
  const stats=useMemo(()=>summarize(rows,minimum),[rows,minimum]);
  const choose=key=>value=>setFilters(f=>({...f,[key]:value}));
  return <div className="mc">
    <div className="mc-heading"><div><div className="mc-kicker">RESEARCH ONLY · NO ALERTS</div>
      <h3>Model Comparison</h3></div>
      <button className="p2-primary" disabled={busy} onClick={()=>setAttempt(n=>n+1)}>{admin?'Run again':'Reload results'}</button>
    </div>
    {busy && <p role="status">Preparing the blind comparison. The first run may take a few seconds…</p>}
    {error && <p role="alert" className="p2-red">{error}</p>}
    {report && <>
      <div className="mc-progress">
        <div><strong>{integer(summary.count)} / {integer(goal)}</strong> distinct lines scored by all three models
          <progress value={Math.min(goal,summary.count)} max={goal}/></div>
        <small>Run: {precise(report.asof)} · Research margin {settings.margin}% · v{report.version}</small>
      </div>
      {!busy && Date.now()-Date.parse(report.asof)>3600000 &&
        <p className="mc-notice">Showing a saved report over an hour old. Reload for an updated comparison.</p>}
      <Method margin={settings.margin}/>
      {extended&&<AnalysisSettings settings={settings} onApply={apply}/>}
      <div className="mc-controls">
        {extended&&<><Selector label="Market" value={filters.market} onChange={choose('market')} options={[['','All markets'],...Object.entries(markets)]}/>
        <label>From (UTC)<input type="date" value={filters.from} onChange={e=>choose('from')(e.target.value)}/></label>
        <label>Through (UTC)<input type="date" value={filters.to} onChange={e=>choose('to')(e.target.value)}/></label></>}
        <Selector label="Side" value={filters.side} onChange={choose('side')} options={Object.entries(sides)}/>
        <Selector label="Benchmark odds" value={filters.odds} onChange={choose('odds')} options={[['','All odds'],...oddsBands.map(n=>[n,n])]}/>
        <Selector label="MAIN gap" value={filters.gap} onChange={choose('gap')} options={[['','All distances'],...(settings.distances??distances).map(n=>[n,n])]}/>
        <label>Search player or game<input type="search" value={filters.query} onChange={e=>choose('query')(e.target.value)} placeholder="Name or team"/></label>
        <label>Value cutoff (%)<input type="number" min="0" step="any" value={cutoff} onChange={e=>setCutoff(e.target.value)} onBlur={()=>setCutoff(String(minimum))}/></label>
      </div>
      <div className="mc-heading"><label><input type="checkbox" checked={filters.matched} onChange={e=>choose('matched')(e.target.checked)}/> Only matching Tipico lines</label>
        <button onClick={()=>{setFilters(defaultSelection);setCutoff('2');}}>Reset filters</button></div>
      {filters.side==='proxy'?<p className="mc-notice">Diagnostic only. Both Under prices are inferred from Over probabilities. These are not posted Under quotes and do not count toward the 1,000-line goal.</p>
        :!summary.under && <p className="mc-notice">No posted Under ALTs in this dataset. Only observed Over prices can be scored directly. Under proxy is a separate diagnostic.</p>}
      <Summary extended={extended} stats={stats} rows={rows} minimum={minimum} settings={settings}/>
      <Evidence extended={extended} rows={rows} margin={settings.margin}/>
    </>}
  </div>;
}

export default memo(ModelComparison);
