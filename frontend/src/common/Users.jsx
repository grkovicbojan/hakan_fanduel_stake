import { useEffect, useRef, useState } from 'react';
import { useConfirmation } from './Confirmation.jsx';
import { api } from './adminApi.js';
import { PHASE2, RESEARCH } from '../../../shared/projects.mjs';
import { Icon } from './Workspace.jsx';
import DataTable from './DataTable.jsx';
import { utc } from './format.js';

// Admin only: who may log in, and which pages each user may open.
const blank = { name: '', password: '', pages: [] };

export default function Users() {
  const ask = useConfirmation();
  const [data, setData] = useState(null);
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  const [members,setMembers] = useState([]);
  const channel = async (user,key,checked) => {
    setSaving(true);
    try {
      const updated = await api.setChannels(user.name,{...user.channels,[key]:checked});
      setData(current=>({...current,users:current.users.map(row=>row.name===user.name ? updated : row)}));
      setMsg(['info','Channel permissions saved for '+user.name+'.']);
    } catch (e) {setMsg(['bad',e.message]);}
    finally {setSaving(false);}
  };
  const editor = useRef(null);

  const load = () => Promise.all([api.users().then(setData),api.premiumMembers().then(setMembers)]).catch(e => setMsg(['bad', e.message]));
  useEffect(() => { load(); }, []);

  const premium = async (name,enabled) => {
    setSaving(true);
    try { setMembers(await api.premiumGrant(name,enabled)); }
    catch (e) {setMsg(['bad',e.message]);}
    finally {setSaving(false);}
  };
  const togglePage = id => setForm(f => ({ ...f, pages: f.pages.includes(id) ? f.pages.filter(p => p !== id && !(id===PHASE2 && p===RESEARCH)) : [...f.pages, id] }));
  const edit = u => {
    setForm({ name: u.name, password: '', pages: u.pages });
    setEditing(true);
    setMsg(null);
    editor.current?.scrollIntoView({ block: 'nearest' });
  };
  const reset = () => { setForm(blank); setEditing(false); };

  const save = async e => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const u = await api.saveUser(form.name, { pages: form.pages, password: form.password || undefined });
      setMsg(['info', `Saved ${u.name}.${u.hasPassword ? '' : ' This user has no password yet, so cannot log in.'}`]);
      reset();
      await load();
    } catch (err) {
      setMsg(['bad', err.message]);
    } finally {
      setSaving(false);
    }
  };
  const signOut = async name => {
    if (!await ask({
      icon: 'logout', title: 'Log out this user?', action: 'Log out user',
      message: <>End all active sessions for <strong>{name}</strong>? Their password and project access will stay the same.</>
    })) return;
    setSaving(true);
    try {
      const { count } = await api.logOutUser(name);
      setMsg(['info', count ? `Signed out ${name} on ${count} device(s).` : 'No active sessions.']);
    } catch (error) { setMsg(['bad', error.message]); }
    finally { setSaving(false); }
  };
  const remove = async name => {
    if (!await ask({
      icon: 'delete', title: 'Delete this user?', action: 'Delete user',
      message: <>This will permanently delete <strong>{name}</strong>, end their sessions and remove their Telegram settings.</>
    })) return;
    setSaving(true);
    try {
      await api.deleteUser(name);
      setMsg(['info', `Deleted ${name}.`]);
      if (form.name === name) reset();
      await load();
    } catch (err) {
      setMsg(['bad', err.message]);
    } finally { setSaving(false); }
  };

  const label = id => id===RESEARCH?'Advanced model analysis':data?.pages.find(p => p.id === id)?.label ?? id;
  return (
    <>
      <h1>Users</h1>
      <p>Manage account access and notification permissions. Configure destinations in <a href="/admin/telegram">Telegram</a> or <a href="/admin/whatsapp">WhatsApp</a>. Granting access does not turn alerts on.</p>
      <div className="card">
        {!data ? <p className="muted">Loading…</p> : (
          <DataTable rows={data.users} rowKey={u => u.name} empty="No users yet." noun="users" initialSort={{ key: 'name', dir: 1 }}
            columns={[
              { key: 'name', label: 'User', render: u => <b>{u.name}</b> },
              { key: 'pages', label: 'Project access', value: u => u.pages.map(label).join(', '),
                render: u => u.pages.length ? <div className="project-grants">{u.pages.map(id =>
                  <span key={id} data-project={id}>{label(id)}</span>)}</div> : <span className="muted">None</span> },
              { key: 'hasPassword', label: 'Password', text: u => (u.hasPassword ? 'set' : 'not set: cannot log in'),
                render: u => (u.hasPassword ? 'set' : <span className="bad-text">not set: cannot log in</span>) },
              { key: 'updatedMs', label: 'Changed', text: u => utc(u.updatedMs) },
              { key: 'channels', label: 'Permissions', sort: false, filter: false,
                render: u => <div className="bot-grants">
                  {Object.entries({telegram:'Telegram',push:'Device push',whatsapp:'WhatsApp (draft)'}).map(([key,label])=>
                    <label key={key}><input type="checkbox" disabled={saving} checked={u.channels[key]}
                      onChange={e=>channel(u,key,e.target.checked)}/> {label}</label>)}
                  <label><input type="checkbox" checked={members.includes(u.name)}
                    disabled={saving || (!members.includes(u.name) && (!u.hasPassword || !u.pages.includes(PHASE2)))}
                    onChange={e=>premium(u.name,e.target.checked)}/> Premium tab</label>
                </div> },
              { key: 'actions', label: '', sort: false, filter: false, className: () => 'actions',
                render: u => (
                  <>
                    <button disabled={saving} onClick={() => edit(u)}>Edit</button>
                    <button disabled={saving} onClick={() => signOut(u.name)}>Log out</button>
                    <button disabled={saving} className="danger" onClick={() => remove(u.name)}>Delete</button>
                  </>
                ) },
            ]} />
        )}
      </div>

      {msg && <div role="status" className={`banner ${msg[0]}`}>{msg[1]}</div>}
      {data && (
        <form className="card" ref={editor} onSubmit={save}>
          <h3>{editing ? `Edit ${form.name}` : 'Add a user'}</h3>
          <div className="grid">
            <label>User name
              <input value={form.name} disabled={editing} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. hakan" />
            </label>
            <label>{editing ? 'New password (empty = keep the old one)' : 'Password (8+ characters)'}
              <input type="password" autoComplete="new-password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} />
            </label>
          </div>
          <fieldset className="project-choices" disabled={saving}>
            <legend>Project access</legend>
            <p className="muted small">Each project is independent. Performance Tracker grants access to the shared paper study, including manual tracking. Leave all unchecked to grant no access.</p>
            <div>
              {data.pages.map(p => (
                <label key={p.id} data-project={p.id}>
                  <input type="checkbox" checked={form.pages.includes(p.id)} onChange={() => togglePage(p.id)} />
                  <Icon name={p.id} size={19}/>{p.label}
                </label>
              ))}
              <label data-project={RESEARCH}>
                <input type="checkbox" disabled={!form.pages.includes(PHASE2)} checked={form.pages.includes(RESEARCH)}
                  onChange={()=>togglePage(RESEARCH)}/><Icon name={PHASE2} size={19}/>Phase 2 · Advanced model analysis
              </label>
            </div>
          </fieldset>
          <div className="row">
            <button disabled={saving} className="primary" type="submit">{editing ? 'Save changes' : 'Add user'}</button>
            {editing && <button type="button" onClick={reset}>Cancel</button>}
          </div>
        </form>
      )}
    </>
  );
}
