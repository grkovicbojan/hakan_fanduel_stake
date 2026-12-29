import {useEffect,useState} from 'react';
import {directions,sources,marketNames,ranges} from '../../../../shared/research.mjs';
import {qs} from '../../common/http.js';
import {getStudy} from './TrackButton.jsx';
import {Totals,Groups,Plot,Ledger,Picks,Settings,ReplaySummary} from './Panels.jsx';
import './tracker.css';

const tabs={overview:'Dashboard',live:'Live selections',bets:'Paper bets',clv:'CLV analysis',results:'Results',performance:'Performance',settings:'Settings'};
const choices=options=>Object.entries(options);
const bands=(cuts,suffix='')=>ranges(cuts,suffix).map((name,i)=>[i,name]);

function Filters({values,change,settings}) {
  const field=(key,title,options)=><label>{title}<select value={values[key]??''} onChange={e=>change({...values,[key]:e.target.value})}>
    <option value="">All</option>{options.map(([k,name])=><option key={k} value={k}>{name}</option>)}
  </select></label>;
  const input=(key,type,title)=><label>{title}<input type={type} value={values[key]??''} onChange={e=>change({...values,[key]:e.target.value})}/></label>;
  return <details className="pt-panel pt-filter-wrap"><summary>Filter observations · {Object.keys(values).filter(k=>k!=='mode' && values[k]).length} active</summary>
    <div className="pt-filters">
      {input('search','search','Player or team')}{input('from','date','From (UTC)')}{input('to','date','Through (UTC)')}
      {field('market','Market',choices(marketNames))}{field('side','Direction',choices(directions))}{field('source','Entry source',choices(sources))}
      {field('band','Original Value',bands(settings.valueCuts,'%'))}{field('odds','Tipico odds',bands(settings.oddsCuts))}
      {field('status','Result',choices({pending:'Pending',won:'Won',lost:'Lost',void:'Void'}))}
      {field('clv','Closing price',choices({available:'Posted',missing:'Missing'}))}

    </div><button onClick={()=>change({mode:values.mode})}>Clear filters</button>
  </details>;
}

export default function Tracker({me}) {
  const history=new URLSearchParams(location.search).get('mode')==='history';
  const [view,setView]=useState(history?'bets':'overview'),[data,setData]=useState(null),[error,setError]=useState('');
  const [filters,setFilters]=useState(history?{mode:'history'}:{}),[page,setPage]=useState(0),[version,setVersion]=useState(0);
  const refresh=()=>setVersion(x=>x+1);
  const reset=f=>{setFilters(f);setPage(0);};
  useEffect(()=>{
    const interval=setInterval(()=>{if(!document.hidden)refresh();},30000);
    return ()=>clearInterval(interval);
  },[]);
  useEffect(()=>{
    const ctrl=new AbortController();
    const timer=setTimeout(()=>{
      getStudy('/report?'+qs({...filters,page}),ctrl.signal).then(r=>{
        if(!ctrl.signal.aborted){setData(r);setError('');}
      }).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});
    },filters.search?200:0);
    return ()=>{ctrl.abort();clearTimeout(timer);};
  },[filters,page,version]);
  return <div className="pt">
    <div className="pt-row"><div><div className="pt-label">NBA PLAYER PROPS · SIMULATED ONLY</div><h1>Performance Tracker</h1></div>
      <button onClick={refresh}>Refresh</button></div>
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p role="status">Loading the study…</p>}
    {data&&<>
      <div className="pt-banner"><div><b>{data.total.toLocaleString('en-US')} / 100,000</b> entries · 1 unit each
        <progress value={data.total} max={data.limit}/></div>
        <div><b>{data.total>=data.limit?'Study full':data.settings.enabled?'Auto tracking on':'Auto tracking off'}</b>
          <small>Minimum +{data.settings.minimum}% · Margin {data.settings.margin}% · One entry per player per game</small></div>
      </div>
      <div className="pt-tabs">{Object.entries(tabs).filter(([k])=>k!=='settings'||me.isAdmin).map(([k,name])=>
        <button key={k} aria-pressed={view===k} onClick={()=>{setView(k);setPage(0);refresh();}}>{name}</button>)}</div>
      {view==='live'?<Picks refresh={version}/>:view==='settings'&&me.isAdmin?
        <Settings data={data} save={()=>{reset({});refresh();}}/>:<>
          <ReplaySummary data={data} mode={filters.mode??''} onMode={mode=>reset({...filters,mode})}/>
          <Filters settings={data.settings} values={filters} change={reset}/>
          <Totals row={data.overall}/>
          {['overview','performance'].includes(view)&&<Plot dates={data.dates}/>}
          {view==='clv'&&<section className="pt-panel"><h3>Closing line value</h3>
            <p>CLV = (entry Tipico odds / last posted fair FanDuel odds − 1) × 100. Only the original market, line and side count. Calculated prices are separate indications, never posted closing prices. A scheduled or live-detection cutoff is provisional until a verified jump ball is available.</p></section>}
          {['overview','clv','performance'].includes(view)&&<Groups title="By original Value" rows={data.byValue}/>}
          {view==='performance'&&<Groups title="By entry odds" rows={data.byOdds}/>}
          {['clv','bets','results'].includes(view)&&<Ledger data={data} page={page} onPage={setPage} refresh={version} title={tabs[view]}/>}
          <p className="pt-foot">Shared study · Dates filter entry time. The profit chart uses the UTC game date for replays and settlement date for live entries. Profit and ROI use settled entries only, including refunded voids in stakes. Win rate excludes voids. Final box scores include overtime. DNP and pushes are void; unverified results stay pending.</p>
        </>}
    </>}
  </div>;
}
