import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { utc } from '../format.js';

// Admin only: who may log in, and which pages each user may open.
const blank = { name: '', password: '', pages: [] };

export default function Users() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = () => api.users().then(setData).catch(e => setMsg(['bad', e.message]));
  useEffect(() => { load(); }, []);

  const togglePage = id => setForm(f => ({ ...f, pages: f.pages.includes(id) ? f.pages.filter(p => p !== id) : [...f.pages, id] }));
  const edit = u => { setForm({ name: u.name, password: '', pages: u.pages }); setEditing(true); setMsg(null); };
  const reset = () => { setForm(blank); setEditing(false); };

  const save = async e => {
    e.preventDefault();
    try {
      const u = await api.saveUser(form.name, { pages: form.pages, password: form.password || undefined });
      setMsg(['info', `Saved ${u.name}.${u.hasPassword ? '' : ' This user has no password yet, so cannot log in.'}`]);
      reset();
      load();
    } catch (err) {
      setMsg(['bad', err.message]);
    }
  };
  const remove = async name => {
    if (!window.confirm(`Delete user ${name}?`)) return;
    try {
      await api.deleteUser(name);
      setMsg(['info', `Deleted ${name}.`]);
      if (form.name === name) reset();
      load();
    } catch (err) {
      setMsg(['bad', err.message]);
    }
  };

  const label = id => data?.pages.find(p => p.id === id)?.label ?? id;
  return (
    <>
      <div className="card">
        <h2>Users</h2>
        <p className="muted small">
          You are the admin (ADMIN_USER in .env) and see every page. Each user below sees only the pages ticked for them.
          They log in with their own name and password in the browser's login box.
        </p>
        {msg && <div className={`banner ${msg[0]}`}>{msg[1]}</div>}
        {!data ? <p className="muted">Loading…</p> : (
          <table>
            <thead><tr><th>User</th><th>Pages</th><th>Password</th><th>Changed</th><th /></tr></thead>
            <tbody>
              {data.users.length === 0 && <tr><td colSpan={5} className="muted">No users yet.</td></tr>}
              {data.users.map(u => (
                <tr key={u.name}>
                  <td><b>{u.name}</b></td>
                  <td>{u.pages.length ? u.pages.map(label).join(', ') : <span className="muted">none</span>}</td>
                  <td>{u.hasPassword ? 'set' : <span className="bad-text">not set: cannot log in</span>}</td>
                  <td>{utc(u.updatedMs)}</td>
                  <td className="actions">
                    <button onClick={() => edit(u)}>Edit</button>
                    <button className="danger" onClick={() => remove(u.name)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {data && (
        <form className="card" onSubmit={save}>
          <h3>{editing ? `Edit ${form.name}` : 'Add a user'}</h3>
          <div className="grid">
            <label>User name
              <input value={form.name} disabled={editing} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. hakan" />
            </label>
            <label>{editing ? 'New password (empty = keep the old one)' : 'Password (8+ characters)'}
              <input type="password" autoComplete="new-password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} />
            </label>
          </div>
          <h4>Pages this user may open</h4>
          <div className="row">
            {data.pages.map(p => (
              <label key={p.id} className="check">
                <input type="checkbox" checked={form.pages.includes(p.id)} onChange={() => togglePage(p.id)} /> {p.label}
              </label>
            ))}
          </div>
          <div className="row">
            <button className="primary" type="submit">{editing ? 'Save changes' : 'Add user'}</button>
            {editing && <button type="button" onClick={reset}>Cancel</button>}
          </div>
        </form>
      )}
    </>
  );
}
