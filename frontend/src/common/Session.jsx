import { useEffect, useRef, useState } from 'react';
import { useConfirmation } from './Confirmation.jsx';
import { call } from './http.js';
import { adminExtensions, adminUsers, pagePath, projects, sportsbookAlerts, sportsbookSettings } from '../../../shared/projects.mjs';
import './session.css';

function destination() {
  const requested = new URLSearchParams(location.search).get('next') || '/';
  try {
    const url = new URL(requested, location.origin);
    const path = pagePath(url.pathname);
    const allowed = ['/', adminUsers, adminExtensions, sportsbookAlerts, sportsbookSettings, ...projects.map(p => p.home)];
    if (url.origin === location.origin && allowed.includes(path)) return path + url.search + url.hash;
  } catch { /* Unknown destinations return to the directory. */ }
  return '/';
}

export function Login() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reveal, setReveal] = useState(false);
  useEffect(() => { document.title = 'Sign in | Odds Monitor'; }, []);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      await call('POST', '/api/login', { name: form.get('name'), password: form.get('password') });
      location.replace(destination());
    } catch (e) {
      setBusy(false);
      setError(e.message);
    }
  }
  return <main className="login-page">
    <form className="login-card" onSubmit={submit}>
      <div className="ws-brand"><span><svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12h5l3-8 4 16 3-8h5"/></svg></span>Odds Monitor</div>
      <h1>Sign in</h1>
      <p>Access your monitoring projects.</p>
      <label htmlFor="login-name">User name</label>
      <input id="login-name" name="name" autoComplete="username" autoCapitalize="none" spellCheck={false} required />
      <label htmlFor="login-password">Password</label>
      <div className="login-secret">
        <input id="login-password" name="password" type={reveal ? 'text' : 'password'} autoComplete="current-password" required />
        <button type="button" aria-label={reveal ? 'Hide password' : 'Show password'} onClick={() => setReveal(!reveal)}>{reveal ? 'Hide' : 'Show'}</button>
      </div>
      {error && <p role="alert">{error}</p>}
      <button className="primary" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  </main>;
}

const time = t => new Date(t).toLocaleString('en-US', {dateStyle:'medium',timeStyle:'short'});
function device(agent) {
  const os = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android' :
    /Windows/.test(agent) ? 'Windows' : /Mac/.test(agent) ? 'Mac' : /Linux/.test(agent) ? 'Linux' : '';
  const browser = /Edg/.test(agent) ? 'Edge' : /Firefox|FxiOS/.test(agent) ? 'Firefox' :
    /Chrome|CriOS/.test(agent) ? 'Chrome' : /Safari/.test(agent) ? 'Safari' : 'Browser';
  return [browser, os].filter(Boolean).join(' on ');
}

export function DeviceMenu({ me }) {
  const ask = useConfirmation();
  const dialog = useRef(null);
  const [devices, setDevices] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    setError('');
    setDevices(null);
    dialog.current.showModal();
    try { setDevices((await call('GET', '/api/sessions')).sessions); }
    catch (e) { setError(e.message); }
  }
  async function signOut(id) {
    if (busy) return;
    if (id === 'all' && !await ask({
      icon: 'logout', title: 'Log out of all devices?', action: 'Log out everywhere',
      message: 'This includes this device. Device notifications will stop until you sign in and enable them again.'
    })) return;
    setBusy(true);
    setError('');
    try {
      const { signedOut } = id === 'all' ? await call('POST', '/api/logout-all')
        : id ? await call('DELETE', '/api/sessions/' + id) : await call('POST', '/api/logout');
      if (signedOut) {
        try { localStorage.setItem('portal-logout', me.sessionId); } catch { /* Storage can be disabled. */ }
        window.dispatchEvent(new Event('session-ended'));
      } else setDevices(list => list.filter(s => s.id !== id));
    } catch (e) {
      setError(e.message);
      if (!dialog.current.open) dialog.current.showModal();
    } finally { setBusy(false); }
  }
  if (!me.sessionId) return <span className="muted">Local mode</span>;
  return <>
    <button className="session-devices" aria-label="Active sessions" title="Active sessions" onClick={load}>
      <b>{me.name[0].toUpperCase()}</b><span>{me.name}</span><span className="device-caption">Devices</span>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <button className="session-logout" disabled={busy} onClick={() => signOut()}>Log out</button>
    <dialog className="sessions" ref={dialog} aria-labelledby="sessions-title">
      <div className="session-row"><h2 id="sessions-title">Active sessions</h2><button onClick={() => dialog.current.close()}>Close</button></div>
      <p>Signed in as <strong>{me.name}</strong>. Logging out stops notifications for that session.</p>
      {error && <p role="alert">{error}</p>}
      {!devices && !error && <p>Loading devices…</p>}
      {devices?.map(s => <div className="session-row session-item" key={s.id}>
        <div><strong>{device(s.agent)}</strong>{s.current && <b>This device</b>}
          <small>Signed in · {time(s.createdAt)}</small><small>Last active · {time(s.lastSeenAt)}</small>
          <small>Expires · {time(s.expiresAt)}</small>
        </div>
        <button disabled={busy} onClick={() => signOut(s.id)}>Log out</button>
      </div>)}
      <button className="session-all" disabled={busy} onClick={() => signOut('all')}>Log out all devices</button>
    </dialog>
  </>;
}
