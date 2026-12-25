import { useEffect, useState } from 'react';
import { api } from './adminApi.js';
import TelegramDialog from './TelegramDialog.jsx';
import { projectById } from '../../../shared/projects.mjs';
import { groupEvents } from '../../../shared/notificationRules.mjs';
import './destinations.css';

function State({configured,enabled,paused}) {
  const live = configured && enabled && !paused;
  return <span className={'delivery-status'+(live?' live':'')}>{!configured ? 'Not configured' :
    paused ? 'Access paused' : enabled ? 'Automatic on' : 'Automatic off'}</span>;
}

export default function Telegram() {
  const [data,setData] = useState(null);
  const [edit,setEdit] = useState(null);
  const [error,setError] = useState('');
  const [query,setQuery] = useState('');
  const load = () => api.destinations().then(d=>{setData(d);setError('');}).catch(e=>setError(e.message));
  useEffect(()=>{load();},[]);
  const open = name=>setEdit({name});
  const internal = data?.groups.find(g=>g.slot==='~internal');
  const groups = data && [
    {slot:'~internal', title:'Internal', item:internal},
    {slot:'~premium', title:'Premium', item:data.premium},
    ...data.groups.filter(g=>g!==internal).map(item=>({slot:item.slot,title:'Group',item}))
  ];
  return <>
    <div className="row between"><h1>Telegram</h1>
      <button className="primary" onClick={()=>open('~group-'+crypto.randomUUID())}>Add group</button>
    </div>
    <p>Manage shared bots and personal alerts separately. Review attempts in <a href="/admin/notifications">Notification History</a>.</p>
    {error && <p className="banner bad">{error} <button onClick={load}>Reload</button></p>}
    {edit && <TelegramDialog account={edit.name} close={()=>{setEdit(null);load();}}/>}
    {!data && !error && <p>Loading destinations…</p>}
    {data && <>
      <h2>Groups and channels</h2>
      <div className="destination-list">
        {groups.map(({slot,title,item})=>{
          const configured = !!item?.chat;
          const legacy = data.legacy.includes(title.toLowerCase());
          return <section className="card" key={slot}>
            <div className="row between"><h3>{title}</h3>
              {!configured && legacy ? <span className="delivery-status">Server configuration</span> :
                <State configured={configured} enabled={item?.enabled}/>}</div>
            {configured ? <>
              <strong>{item.bot ? item.label : 'Premium Telegram'}</strong>
              <p className="small muted">{[item.bot,item.groupType,'Chat '+item.chat].filter(Boolean).join(' · ')}</p>
              <p>{item.projects.map(id=>projectById[id].label).join(' / ')}</p>
              <p className="small muted">{item.events.map(k=>groupEvents[k]).join(' · ') || 'No automatic events'}</p>
            </> : <p>{slot==='~internal' ? 'Connect the team bot to a group and select the projects it monitors.'
              : 'Only qualifying, posted Phase 2 matching lines. Manage Premium tab access in Users.'}</p>}
            {legacy && <p className="small muted">Website settings override the server destination. Removing them restores it.</p>}
            <div className="row"><button onClick={()=>open(slot)}>{configured?'Manage':'Configure'} {title.toLowerCase()}</button></div>
          </section>;
        })}
      </div>
      <div className="row between"><h2>Personal alerts · Phase 2</h2>
        <div className="row"><State configured={data.personal.hasToken} enabled={data.personal.enabled}/>
          <button onClick={()=>open(undefined)}>My Telegram</button></div>
      </div>
      <div className="card destinations">
        <input aria-label="Search users" type="search" placeholder="Search users" value={query} onChange={e=>setQuery(e.target.value)}/>
        {data.accounts.filter(u=>u.name.includes(query.trim().toLowerCase())).map(u=>
          <div className="row between" key={u.name}><div><strong>{u.name}</strong>
            {(!u.eligible || !u.allowed) && <p className="small muted">Requires a password, Phase 2 and Telegram access in Users.</p>}</div>
            <div className="row"><State {...u} paused={!u.eligible || !u.allowed}/>
              <button onClick={()=>open(u.name)}>Telegram</button></div>
          </div>)}
        {!data.accounts.length && <p className="muted">Add accounts in <a href="/admin/users">Users</a>.</p>}
      </div>
    </>}
  </>;
}
