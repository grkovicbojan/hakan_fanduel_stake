import { ConfirmationProvider } from './Confirmation.jsx';
import { DeviceMenu } from './Session.jsx';
import { call } from './http.js';
import { useEffect, useRef, useState } from 'react';
import { adminPages, adminUsers, adminExtensions, canAccess, pagePath, projectById, projects } from '../../../shared/projects.mjs';
import './workspace.css';

const icons = {
  logo: <path d="M2 12h5l3-8 4 16 3-8h5" />,
  grid: <><rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/></>,
  users: <><circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v1M16 5a3.5 3.5 0 0 1 0 6.5M18 14.5c2.5.6 4 2.2 4 5"/></>,
  extension: <path d="M4 4h6a3 3 0 1 1 6 0h4v6a3 3 0 1 1 0 6v4h-6a3 3 0 1 0-6 0H4v-5a3 3 0 1 0 0-6Z"/>,
  arrow: <path d="M4 12h16m-6-6 6 6-6 6"/>,
  telegram: <path d="m3 11 18-8-4 18-6-5-4 3 1-6 9-6-10 5Z"/>,
  whatsapp: <path d="M4 17a10 10 0 1 1 4 4l-5 1 1-5ZM8 7c-3 4 4 11 8 9l1-2-3-1-1 1-3-3 1-1-1-3Z"/>,
  history: <path d="M3 11a9 9 0 1 1 3 8M3 5v6h6m3-4v6l4 2"/>,
  down: <path d="m6 9 6 6 6-6" />,
  'nba-performance': <path d="M3 3v18h18M7 17v-6m5 6V6m5 11V9m4 8V3"/>,
  betburger: <><path d="M8 5 2 12l6 7M16 5l6 7-6 7M14 3l-4 18"/></>,
  'fanduel-sportsbook': <><path d="M3 7h18l-4-4m4 14H3l4 4M19 11v2M5 11v2"/></>,
  'fanduel-tipico': <><path d="M3 7h5m4 0h9M3 17h10m4 0h4"/><circle cx="10" cy="7" r="2.4"/><circle cx="15" cy="17" r="2.4"/></>,
  'fanduel-tipico-phase-2': <><path d="M3 20V4m0 16h18M7 14l4-5 4 3 6-8m-5 0h5v5"/></>,
};

export function Icon({ name, size = 17 }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>;
}

function ProjectMenu({ active, allowed }) {
  const menu = useRef(null);
  useEffect(() => {
    const close = event => {
      if (!menu.current) return;
      if (!menu.current.contains(event.target) || event.key === 'Escape') menu.current.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    document.addEventListener('focusin', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
      document.removeEventListener('focusin', close);
    };
  }, []);
  return <details className="ws-switch" ref={menu}>
    <summary><Icon name={active?.id ?? 'grid'}/>{active?.label ?? 'Projects'}<Icon name="down" size={15}/></summary>
    <div className="ws-options">
      <a href="/"><Icon name="grid"/>All projects</a>
      {allowed.map(p => <a key={p.id} href={p.home} aria-current={p.id === active?.id ? 'page' : undefined}>
        <Icon name={p.id}/>{p.label}
      </a>)}
    </div>
  </details>;
}

function Header({ me, active, allowed, path }) {
  return <header className="ws-header">
    <a className="ws-brand" href="/"><span><Icon name="logo" size={23}/></span>Odds Monitor</a>
    {path !== '/' && <ProjectMenu active={active} allowed={allowed}/>}
    <div className="ws-account">
      {me.isAdmin && <nav className="ws-admin" aria-label="Administration">
        {Object.entries(adminPages).map(([url,title])=>
          <a key={url} href={url} aria-current={path === url ? 'page' : undefined}>
            <Icon name={url===adminUsers ? 'users' : url===adminExtensions ? 'extension' : title==='Notification History' ? 'history' : title.toLowerCase()}/>
            {title}
          </a>)}
      </nav>}
      <DeviceMenu me={me}/>
    </div>
  </header>;
}

// Permission is checked at the gateway on every request. Here we also clear
// open views after a revocation and never render project content while loading.
export function Workspace({ project, adminOnly = false, children }) {
  const path = pagePath(location.pathname);
  const [me,setMe] = useState(null);
  const [error,setError] = useState(false);
  useEffect(() => {
    let seq = 0;
    let current;
    const ended = () => {
      ++seq;
      setMe(null);
      location.replace('/login');
    };
    const storage = event => {
      if (event.key === 'portal-logout' && event.newValue === current) ended();
    };
    window.addEventListener('session-ended', ended);
    window.addEventListener('storage', storage);
    const check = async () => {
      const request = ++seq;
      try {
        const user = await call('GET', '/api/me');
        if (request !== seq) return;
        if ((adminOnly && !user.isAdmin) || (project && !canAccess(user, project))) {
          setMe(null);
          location.replace('/');
          return;
        }
        if (current && current !== user.sessionId) {
          location.reload();
          return;
        }
        current = user.sessionId;
        setMe(user);
        setError(false);
      } catch {
        if (request === seq) { setMe(null); setError(true); }
      }
    };
    check();
    const timer = setInterval(check, 30000);
    const events = ['focus', 'pageshow', 'access-denied'];
    events.forEach(name => window.addEventListener(name, check));
    return () => {
      ++seq;
      clearInterval(timer);
      events.forEach(name => window.removeEventListener(name, check));
      window.removeEventListener('session-ended', ended);
      window.removeEventListener('storage', storage);
    };
  }, [adminOnly, project]);
  const active = projectById[project];
  useEffect(() => {
    const title = active?.label ?? adminPages[path] ?? 'Projects';
    document.title = title + ' | Odds Monitor';
  }, [active, path]);
  if (!me) return <main className="ws-loading" role="status">{error ?
    <>Could not verify access. <button onClick={() => location.reload()}>Retry</button></> : 'Checking access…'}</main>;
  const allowed = projects.filter(p => canAccess(me, p.id));
  return <ConfirmationProvider>
    <Header me={me} active={active} allowed={allowed} path={path}/>
    {me.isAdmin && me.collectorWarning && <div className="ws-collector-warning" role="alert">
      <strong>Tipico collector warning</strong> · {me.collectorWarning.reason}{' '}
      Since {new Date(me.collectorWarning.since).toLocaleString('en-US')}.{' '}
      {path !== adminExtensions && <a href={adminExtensions}>Check Extensions</a>}
    </div>}
    {children({ me, allowed })}
  </ConfirmationProvider>;
}
