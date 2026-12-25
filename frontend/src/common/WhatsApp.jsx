import { useEffect, useState } from 'react';
import { PHASE2, projectById } from '../../../shared/projects.mjs';
import { api } from './adminApi.js';
import { useConfirmation } from './Confirmation.jsx';
import { DestinationRules } from './DestinationRules.jsx';
import './destinations.css';

export default function WhatsApp() {
  const [drafts,setDrafts] = useState([]);
  const [form,setForm] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const ask = useConfirmation();
  useEffect(()=>{api.drafts().then(setDrafts).catch(e=>setError(e.message));},[]);
  const change = values=>setForm({...form,...values});
  const edit = draft=>{
    setError('');
    setForm(draft ? {id:draft.id,...draft.settings} : {
      id:crypto.randomUUID(),label:'',kind:'phone',recipient:'',projects:[PHASE2],events:['movement'],
      minimum:2,margin:7,photo:false,video:false
    });
  };
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    try {
      setDrafts(await api.saveDraft(form.id,{...form, enabled:false, margin:Number(form.margin),minimum:Number(form.minimum)}));
      setForm(null);
      setError('');
    } catch(e){setError(e.message);} finally {setBusy(false);}
  }
  async function remove(draft) {
    if (!await ask({title:'Delete draft?',message:<>Remove <strong>{draft.settings.label}</strong> from this website?</>,icon:'delete',action:'Delete draft'})) return;
    setBusy(true);
    try { setDrafts(await api.removeDraft(draft.id));setError(''); }
    catch(e){setError(e.message);} finally {setBusy(false);}
  }
  return <>
    <div className="row between"><h1>WhatsApp</h1>
      {!form && <button className="primary" onClick={()=>edit()}>Add draft</button>}</div>
    <p><span className="delivery-status">Not connected</span> Prepare destinations and rules. No provider is active, no messages are sent and no charges are incurred.</p>
    {form ? <form className="card draft-form" onSubmit={save}>
      <fieldset disabled={busy}>
        <h2>Destination draft</h2>
        <div className="grid">
          <label>Label<input required maxLength={80} value={form.label} onChange={e=>change({label:e.target.value})}/></label>
          <label>Destination type<select value={form.kind} onChange={e=>change({kind:e.target.value,recipient:''})}>
            <option value="phone">Phone number</option><option value="group">Group ID</option>
          </select></label>
          <label>{form.kind==='phone' ? 'Phone with country code' : 'Group ID'}
            <input required maxLength={100} value={form.recipient} onChange={e=>change({recipient:e.target.value})}
              placeholder={form.kind==='phone'?'+12025550123':'Provider group ID'}/></label>
        </div>
        <DestinationRules form={form} change={change}/>
        <div className="row"><button className="primary">Save draft</button>
          <button type="button" onClick={()=>{setForm(null);setError('');}}>Cancel</button></div>
      </fieldset>
    </form> : <div className="card destinations">
      {!drafts.length && <p>No saved drafts. Use Add draft to prepare your first destination.</p>}
      {drafts.map(d=><div className="row between" key={d.id}>
        <div><strong>{d.settings.label}</strong> · {d.settings.recipient}
          <p className="small muted">{d.settings.projects.map(id=>projectById[id].label).join(' / ')}</p>
        </div>
        <div className="row"><span className="delivery-status">Draft</span>
          <button disabled={busy} onClick={()=>edit(d)}>Edit</button>
          <button disabled={busy} className="danger" onClick={()=>remove(d)}>Delete</button>
        </div>
      </div>)}
    </div>}
    {error && <p role="alert" className="banner bad">{error}</p>}
  </>;
}
