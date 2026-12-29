import { useEffect, useState } from 'react';
import { marketNames,sources,directions,parseCuts,defaultsForStudy } from '../../../../shared/research.mjs';
import {call} from '../../common/http.js';
import {getStudy,TrackButton} from './TrackButton.jsx';

export const fmt=(n,places=2)=>Number.isFinite(n)?n.toFixed(places):'—';
export const pct=n=>Number.isFinite(n)?(n>0?'+':'')+fmt(n)+'%':'—';
const rate=n=>Number.isFinite(n)?fmt(n)+'%':'—';
const price=n=>fmt(n,4);
export const color=n=>n>0?'pt-positive':n<0?'pt-negative':'';
const when=d=>d?new Date(d).toISOString().replace('T',' ').slice(0,19):'—';
const atMillis=d=>new Date(d).toISOString().replace('T',' ').slice(0,23);
const count=n=>n.toLocaleString('en-US');
const label=r=>directions[r.side]+' '+r.line+' · '+marketNames[r.market];

export function Totals({row:r}) {
  return <div className="pt-totals">
    {[
      ['Entries',count(r.bets),count(r.games)+' distinct games'],
      ['Win rate',rate(r.winRate),r.wins+' won · '+r.losses+' lost · '+r.voids+' void'],
      ['Mean entry odds',price(r.odds),r.pending+' pending · 1 unit each'],
      ['Mean original Value',pct(r.value),'Frozen at entry'],
      ['Mean CLV',pct(r.clv),r.priced+' posted · '+r.missing+' missing'],
      ['Turnover',count(r.bets)+' u',count(r.stakes)+' settled units'],
      ['Payout',fmt(r.payout)+' u','Includes returned stakes'],
      ['Net profit',fmt(r.profit)+' u',count(r.risked)+' decisions',color(r.profit)],
      ['ROI',pct(r.roi),'Net / settled stakes',color(r.roi)]
    ].map(([name,val,desc,cls])=><section key={name}><small>{name}</small><b className={cls}>{val}</b><small>{desc}</small></section>)}
  </div>;
}

export function Groups({rows,title}) {
  return <section className="pt-panel"><h3>{title}</h3>
    <div className="pt-scroll"><table>
      <thead><tr>{['Range','Bets','Win rate','Avg. CLV','Net (u)','ROI','Games','Won','Lost','Void','Pending','Avg. odds','Avg. Value','CLV n','Missing CLV','Stake / bet','Stakes (u)','Turnover (u)','Payout (u)'].map(k=><th key={k}>{k}</th>)}</tr></thead>
      <tbody>{rows.map(r=><tr key={r.label}><th>{r.label}</th><td>{r.bets}</td><td>{rate(r.winRate)}</td>
        <td>{pct(r.clv)}</td><td className={color(r.profit)}>{fmt(r.profit)}</td><td className={color(r.roi)}>{pct(r.roi)}</td>
        <td>{r.games}</td><td>{r.wins}</td><td>{r.losses}</td><td>{r.voids}</td><td>{r.pending}</td><td>{price(r.odds)}</td>
        <td>{pct(r.value)}</td><td>{r.priced}</td><td>{r.missing}</td><td>1</td><td>{r.stakes}</td><td>{r.bets}</td><td>{fmt(r.payout)}</td>
      </tr>)}</tbody>
    </table></div></section>;
}

export function Plot({dates}) {
  const series=dates.map(d=>d.profit);
  const min=Math.min(0,...series),max=Math.max(0,...series);
  const y=v=>130-112*(v-min)/(max-min||1);
  const x=i=>12+776*i/series.length;
  return <section className="pt-panel"><h3>Cumulative profit · units</h3>
    {!dates.length?<p>The profit curve starts with the first settlement.</p>:<>
      <svg className="pt-plot" viewBox="0 0 800 150" role="img" aria-label={'Cumulative profit ending at '+fmt(series.at(-1))+' units'}>
        <path d={'M12 '+y(0)+'H788'} stroke="#b9c7dc" strokeDasharray="5 5"/>
        <polyline fill="none" stroke="#2358bc" strokeWidth="3" points={[0,...series].map((v,i)=>x(i)+','+y(v)).join(' ')}/>
        {dates.map((d,i)=><circle key={d.day} cx={x(i+1)} cy={y(d.profit)} r="4" fill="#14806b"><title>{d.day} · {fmt(d.profit)} u</title></circle>)}
      </svg>
      <div className="pt-row"><small>{dates[0].day}</small><b>Range {fmt(min)} to {fmt(max)} u</b><small>{dates.at(-1).day}</small></div>
      <details><summary>Daily closing balances</summary>{dates.map(d=><p key={d.day}>{d.day} · {fmt(d.profit)} units</p>)}</details>
    </>}
  </section>;
}

export function Picks({refresh}) {
  const [list,setList]=useState(null);
  const [query,setQuery]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    const ctrl=new AbortController();
    getStudy('/picks',ctrl.signal).then(rows=>{setList(rows);setError('');}).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});
    return ()=>ctrl.abort();
  },[refresh]);
  const items=list?.filter(p=>[p.player,p.game,marketNames[p.market],p.side,p.line].join(' ').toLowerCase().includes(query.toLowerCase()));
  return <section className="pt-panel"><div className="pt-row"><h3>Live selections · {items?.length??'…'}</h3>
    <input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Player, team or market" aria-label="Filter live selections"/></div>
    <p>Manual tracking can include entries below your automatic threshold. The server verifies the latest price before saving.</p>
    {error&&<p role="alert">{error}</p>}
    {items?.map(p=><div className="pt-entry" key={p.id}>
      <div><strong>{p.player}</strong><small>{p.game}</small><small>{label(p)}</small></div>
      <div>Tipico <b>{price(p.tpOdds)}</b><small>Fair FD {price(p.fair)} · {sources[p.source]}</small></div>
      <div><b className={color(p.value)}>{pct(p.value)}</b><small>Starts {when(p.start)}</small></div>
      <TrackButton pick={p} onSaved={()=>setList(ls=>ls.map(r=>r.fdGame===p.fdGame&&r.playerKey===p.playerKey?{...r,tracked:true}:r))}/>
    </div>)}
    {!items?.length && <p>{list?'No matching pre-game prices.':'Checking available prices…'}</p>}
  </section>;
}

function EntryHistory({id,refresh}) {
  const [data,setData]=useState(null),[error,setError]=useState('');
  useEffect(()=>{
    const c=new AbortController();
    getStudy('/bets/'+id,c.signal).then(r=>{setData(r);setError('');}).catch(e=>{if(!c.signal.aborted)setError(e.message);});
    return ()=>c.abort();
  },[id,refresh]);
  if(error||!data)return <p>{error||'Loading observations…'}</p>;
  const {bet:b,ticks}=data;
  const r=b.entry,close=b.closing?.posted,calc=b.closing?.calculated;
  return <div className="pt-detail">
    <p>Recorded {when(b.recorded_at)} UTC · {r.origin==='history'?'Historical replay':b.manual?'Manual':'Automatic'} · Stake 1 unit · Margin {r.margin}% · {sources[r.source]} · Raw FD {price(r.raw)}</p>
    {r.origin==='history'&&<p>Simulated entry from archived prices. Trigger {atMillis(r.triggeredAt)} · Tipico {atMillis(r.tpAt)} · FanDuel {atMillis(r.observed)} UTC.</p>}
    <p>Original {pct(r.value)} · Low {pct(b.low)} · High {pct(b.high)} · Scheduled {when(b.starts)} UTC</p>
    {b.closed_at && <><p>Cutoff {when(b.closed_at)} · {b.closing.basis}. {close?
      'Last posted '+sources[close.source]+' · Fair '+price(close.fair)+' · '+close.age+' s before cutoff at '+when(close.observed)+(close.stale?' · Stale price':''):
      'No matching posted closing price. Excluded from mean CLV.'}</p>
      {calc&&<p>Last calculated indication · {sources[calc.source]} · {pct(calc.value)} at {when(calc.observed)}. Not counted as posted CLV.</p>}</>}
    {b.note&&<p>{b.note}</p>}
    {b.result?.evidence&&<a href={b.result.evidence} target="_blank" rel="noreferrer">Reviewed inactive listing ↗</a>}
    {b.result&&<p>{b.result.provider} · {b.result.reason} · {b.result.name} {b.result.actual!=null&&
      <>· {b.result.actual} total ({b.result.points} PTS / {b.result.rebounds} REB / {b.result.assists} AST)</>} · {r.origin==='history'?'Graded on import':'Settled'} {when(b.settled_at)} UTC</p>}
    <div className="pt-scroll"><table>
      <thead><tr><th>Observation · UTC</th><th>Value</th><th>Fair FD</th><th>Source</th><th>FD MAIN</th><th>Tipico MAIN</th><th>Live Tipico</th></tr></thead>
      <tbody>{ticks.map(({at,quote:q},i)=><tr key={i}><th>{atMillis(at)}</th><td>{pct(q.value)}</td><td>{price(q.fair)}</td>
        <td>{sources[q.source]??'Unavailable'}</td><td>{q.fdMain??'—'}</td><td>{q.tpMain??'—'}</td><td>{price(q.tpCurrent)}</td></tr>)}</tbody>
    </table></div>
  </div>;
}

export function Ledger({data,page,onPage,refresh,title}) {
  const [expanded,setExpanded]=useState(new Set());
  function toggle(id,isOpen) {
    setExpanded(old=>{
      const next=new Set(old);
      if(isOpen) next.add(id); else next.delete(id);
      return next;
    });
  }
  return <section className="pt-panel"><div className="pt-row"><h3>{title} · {count(data.overall.bets)}</h3><small>Newest first · Times in UTC</small></div>
    <p>Open an entry to inspect its price history. Value always uses the original Tipico price and threshold.</p>
    {data.bets.map(b=>{
      const r=b.entry,c=b.closing?.posted;
      return <details key={b.id} className="pt-bet" onToggle={e=>toggle(b.id,e.currentTarget.open)}><summary className="pt-entry">
        <div><strong>{r.player} · {directions[r.side]} {r.line}</strong><small>{r.game}</small><small>{marketNames[r.market]} · {when(b.recorded_at)}</small>
          <small>{r.origin==='history'?'Historical replay':b.manual?'Manual':'Live · Automatic'}</small></div>
        <div>Tipico {price(r.tpOdds)}<small>Fair FD {price(r.fair)} · {sources[r.source]}</small><small>Original {pct(r.value)}</small></div>
        <div>{b.closed_at?'CLV ':'Current '}{b.closed_at?(c?pct(c.value):'Unavailable'):pct(b.current_quote.value)}
          <small>{b.closed_at?(c?.stale?'Stale · ':'')+b.closing.basis:sources[b.current_quote.source]??'No current price'}</small>
          <small>Low {pct(b.low)} · High {pct(b.high)}</small></div>
        <div><b className={color(b.profit)}>{b.status.toUpperCase()}</b><small>{b.profit==null?'Awaiting result':fmt(b.profit)+' u'} · Details</small></div>
      </summary>{expanded.has(b.id)&&<EntryHistory id={b.id} refresh={refresh}/>}</details>;
    })}
    {!data.bets.length&&<p>No entries in this selection. Try Live selections or change the filters.</p>}
    {(page>0||data.overall.bets>30)&&<div className="pt-row"><button disabled={!page} onClick={()=>onPage(page-1)}>Previous</button>
      Page {page+1} of {Math.max(1,Math.ceil(data.overall.bets/30))}<button disabled={(page+1)*30>=data.overall.bets} onClick={()=>onPage(page+1)}>Next</button></div>}
  </section>;
}

export function Settings({data,save}) {
  const [draft,setDraft]=useState(data.settings);
  const [note,setNote]=useState(''),[busy,setBusy]=useState(false);
  const patch=partial=>{setDraft(d=>({...d,...partial}));setNote('');};
  const choices=(key,title,options)=><fieldset><legend>{title}</legend>{Object.entries(options).map(([k,name])=>
    <label key={k}><input type="checkbox" checked={draft[key].includes(k)} onChange={e=>patch({[key]:e.target.checked?
      [...draft[key],k]:draft[key].filter(v=>v!==k)})}/>{name}</label>)}</fieldset>;
  async function submit(e) {
    e.preventDefault();setBusy(true);
    try{
      const cuts=x=>Array.isArray(x)?x:parseCuts(x);
      const settings=await call('POST','/api/performance/settings',{...draft,minimum:Number(draft.minimum),margin:Number(draft.margin),
        oddsCuts:cuts(draft.oddsCuts),valueCuts:cuts(draft.valueCuts)});
      setDraft(settings);setNote('Saved. Existing entries retain their original margin and prices.');save();
    }catch(e){setNote(e.message);}finally{setBusy(false);}
  }
  return <form className="pt-panel pt-config" onSubmit={submit}>
    <h3>Shared study settings</h3>
    <p>Administrator only. Selection rules apply to new automatic entries. Range changes regroup statistics without modifying entries. No real bets are placed.</p>
    <label><input type="checkbox" checked={draft.enabled} onChange={e=>patch({enabled:e.target.checked})}/> Automatically record qualifying selections</label>
    <div className="pt-filters">{[['minimum','Minimum Value (%)'],['margin','FanDuel margin (%)']].map(([k,title])=>
      <label key={k}>{title}<input type="number" required min="0" step="any" value={draft[k]} onChange={e=>patch({[k]:e.target.value})}/></label>)}</div>
    {choices('markets','Markets',marketNames)}{choices('sides','Direction',directions)}{choices('sources','Price sources',sources)}
    <p>Enter increasing boundaries separated by commas. The final interval has no upper bound.</p>
    <div className="pt-filters">{[['valueCuts','Original Value boundaries (%)'],['oddsCuts','Tipico odds boundaries']].map(([k,title])=>
      <label key={k}>{title}<input required value={Array.isArray(draft[k])?draft[k].join(', '):draft[k]} onChange={e=>patch({[k]:e.target.value})}/></label>)}</div>
    <button className="primary" disabled={busy}>Save settings</button> <button type="button" onClick={()=>patch(defaultsForStudy)}>Load defaults</button>
    <p role="status">{note}</p>
  </form>;
}

const reasons={recorded:'Recorded',below:'Outside rules',noPrice:'No comparable price',
  unmatched:'Player not matched',unstable:'Not confirmed for one second'};

function ReplayPlayers({games}) {
  const [query,setQuery]=useState(''),[reason,choose]=useState('');
  const items=games.flatMap(g=>g.roster.filter(p=>(!reason||p.reason===reason) &&
    (p.player+' '+g.game).toLowerCase().includes(query.trim().toLowerCase())).map(p=>({...p,game:g.game,cutoff:g.cutoff})));
  return <details>
    <summary>Player decisions · {count(items.length)}</summary>
    <div className="pt-filters">
      <label>Search replay players<input type="search" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <label>Decision<select value={reason} onChange={e=>choose(e.target.value)}><option value="">All decisions</option>
        {Object.entries(reasons).map(([k,t])=><option key={k} value={k}>{t}</option>)}
      </select></label>
    </div>
    <div className="pt-scroll"><table><thead><tr><th>Player</th><th>Decision</th><th>Game</th><th>Tip-off UTC</th></tr></thead>
      <tbody>{items.map((p,i)=><tr key={i}><th>{p.player}</th><td>{reasons[p.reason]}</td><td>{p.game}</td><td>{when(p.cutoff)}</td></tr>)}</tbody>
    </table></div>
  </details>;
}

export function ReplaySummary({data,mode,onMode}) {
  const replay=data.archive??[];
  const sum=key=>replay.reduce((n,r)=>n+r[key],0);
  const entries=sum('recorded');
  const live=data.total-entries;
  const choices=[['','All entries'],['live','Live study only'],['history','Historical replay only'],['auto','Automatic only (live)'],['manual','Manual only']];
  return <section className="pt-panel pt-replay">
    <div className="pt-row">
      <div><h3>{choices.find(([k])=>k===mode)?.[1]}</h3>
        <small>Study totals · {count(live)} live / manual · {count(entries)} reconstructed</small></div>
      <label>Recorded by <select value={mode} onChange={e=>onMode(e.target.value)}>
        {choices.map(([k,t])=><option key={k} value={k}>{t}</option>)}
      </select></label>
    </div>
    {replay.length>0&&<details>
      <summary>Replay audit · {count(sum('players'))} player-games reviewed → {count(entries)} entries</summary>
      <p>All {replay.length} past games, before report filters. Archived changes are not continuous snapshots. Only prices observed before tip-off count. Each player can enter once per game after one second at a qualifying price. Unrecorded changes cannot be recovered.</p>
      <p>Not recorded: {sum('below')} outside the rules · {sum('missing')} without comparable prices · {sum('unmatched')} unmatched · {sum('unstable')} not confirmed in time.</p>
      <ReplayPlayers games={replay}/>
      <div className="pt-scroll"><table>
        <thead><tr><th>Game</th><th>Tip-off UTC</th><th>Players</th><th>Recorded</th><th>Outside rules</th><th>No price</th><th>Unmatched</th><th>Not confirmed</th><th>Minimum</th><th>Margin</th></tr></thead>
        <tbody>{replay.map(g=><tr key={g.game+g.cutoff}><th>{g.game}</th><td>{when(g.cutoff)}</td>
          <td>{g.players}</td><td>{g.recorded}</td><td>{g.below}</td><td>{g.missing}</td><td>{g.unmatched}</td>
          <td>{g.unstable}</td><td>{g.minimum}%</td><td>{g.margin}%</td></tr>)}</tbody>
      </table></div>
    </details>}
  </section>;
}
