import { useEffect, useState } from 'react';
import { projects, projectById } from '../../../shared/projects.mjs';
import { groupEvents, phase2Events } from '../../../shared/notificationRules.mjs';
import { api } from './adminApi.js';
import { useConfirmation } from './Confirmation.jsx';
import { utc } from './format.js';
import './destinations.css';

const titles={...groupEvents,...phase2Events,value:'Value bet',share:'Manual quote',video:'Recording',photo:'Screenshot',test:'Test message'};
export default function NotificationHistory() {
  const ask=useConfirmation();
  const [filters,setFilters]=useState({channel:'',project:'',status:''});
  const [rows,setRows]=useState([]);
  const [note,setNote]=useState('');
  const [busy,setBusy]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const [cursors,setCursors]=useState([]);
  const before=cursors.at(-1);
  useEffect(()=>{
    let live=true;
    setBusy(true);
    api.history({...filters,before}).then(result=>{if(live)setRows(result);})
      .catch(e=>{if(live){setRows([]);setNote(e.message);}}).finally(()=>{if(live)setBusy(false);});
    return ()=>{live=false;};
  },[filters,before,refresh]);
  async function retry(row) {
    if (!await ask({icon:'send',title:'Retry delivery?',action:'Retry',message:<>Resend the original message to <strong>{row.destination}</strong>? If the provider timed out, a duplicate may arrive.</>})) return;
    setBusy(true);
    try { await api.retry(row.id); setNote('Telegram accepted the retry.'); }
    catch(e) { setNote(e.message); }
    finally { setRefresh(n=>n+1);setCursors([]); }
  }
  function filter(key,options,title) {
    return <label>{title}<select value={filters[key]} onChange={e=>{
      setFilters({...filters,[key]:e.target.value});setCursors([]);setNote('');
    }}><option value="">All</option>
      {options.map(([id,name])=><option value={id} key={id}>{name}</option>)}</select></label>;
  }
  return <>
    <div className="row between"><h1>Notification History</h1>
      <button disabled={busy} onClick={()=>{setCursors([]);setRefresh(n=>n+1);setNote('');}}>Refresh</button></div>
    <p>Last 30 days · Accepted means the provider accepted the request, not that the recipient read it. Eligible failed Telegram text can be retried briefly. Time-sensitive value bets are not replayed.</p>
    <div className="card destinations">
      <div className="grid">
        {filter('project',projects.map(p=>[p.id,p.label]),'Project')}
        {filter('channel',[['Telegram','Telegram'],['Push','Device push']],'Channel')}
        {filter('status',[['Accepted','Accepted'],['Failed','Failed']],'Status')}
      </div>
      {note && <p className="banner info" role="status">{note}</p>}
      {busy ? <p role="status">Loading…</p> : !rows.length ? <p>No matching deliveries.</p> :
        rows.map(row=><article className="delivery-entry" key={row.id}>
          <div><strong>{row.channel} · {row.destination}</strong><small>#{row.id} · {utc(row.at)}</small></div>
          <div>{titles[row.category] ?? row.category}{row.subject && ' · '+row.subject}
            <small>{projectById[row.project]?.label ?? 'Administration'}{row.retryOf && ' · Retry of #'+row.retryOf}</small>
            {row.valueSnapshot && <details><summary>Prices at detection</summary>
              <p style={{whiteSpace:'pre-wrap'}}>{row.valueSnapshot}</p>
            </details>}
          </div>
          <div><span className={'delivery-status '+(row.status==='Accepted'?'live':'failed')}>{row.status}</span>
            {row.reason && <small>{row.reason}</small>}</div>
          {row.retryable ? <button onClick={()=>retry(row)}>Retry</button> : row.claimed && <small>Retry requested</small>}
        </article>)}
      <div className="row">
        <button disabled={busy || !before} onClick={()=>setCursors(cursors.slice(0,-1))}>Newer</button>
        <button disabled={busy || rows.length<100} onClick={()=>setCursors([...cursors,rows.at(-1).id])}>Older</button>
      </div>
    </div>
  </>;
}
