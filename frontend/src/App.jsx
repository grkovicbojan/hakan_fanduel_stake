import { lazy, Suspense } from 'react';
import { Login } from './common/Session.jsx';
import { Workspace } from './common/Workspace.jsx';
import Projects from './common/Projects.jsx';
import {
  BETBURGER, PHASE1, PHASE2, TRACKER, SPORTSBOOK, adminExtensions, adminUsers, adminTelegram, adminWhatsApp, adminHistory, pagePath, projectById,
  sportsbookAlerts, sportsbookSettings
} from '../../shared/projects.mjs';

// Download the requested screen in parallel with the session check. No project
// data is fetched or displayed until Workspace confirms access.
function screen(path, load) {
  if (pagePath(location.pathname) === path) load().catch(() => {});
  return lazy(load);
}

const screens = new Map([
  ['/', { Screen: Projects, layout: 'project-home' }],
  [adminUsers, { Screen: screen(adminUsers, () => import('./common/Users.jsx')), adminOnly: true, layout: 'project-admin' }],
  [adminTelegram, { Screen: screen(adminTelegram, () => import('./common/Telegram.jsx')), adminOnly:true, layout:'project-admin' }],
  [adminWhatsApp, { Screen: screen(adminWhatsApp, () => import('./common/WhatsApp.jsx')), adminOnly:true, layout:'project-admin' }],
  [adminHistory, { Screen: screen(adminHistory, () => import('./common/NotificationHistory.jsx')), adminOnly:true, layout:'project-admin' }],
  [adminExtensions, { Screen: screen(adminExtensions, () => import('./common/Extension.jsx')), adminOnly: true }],
  [projectById[BETBURGER].home, { project: BETBURGER, Screen: screen(projectById[BETBURGER].home, () => import('./projects/betburger/BetBurger.jsx')) }],
  [projectById[SPORTSBOOK].home, { project: SPORTSBOOK, Screen: screen(projectById[SPORTSBOOK].home, () => import('./projects/sportsbook/Dashboard.jsx')), tab: 'Dashboard' }],
  [sportsbookAlerts, { project: SPORTSBOOK, Screen: screen(sportsbookAlerts, () => import('./projects/sportsbook/Alert.jsx')), tab: 'Alerts' }],
  [sportsbookSettings, { project: SPORTSBOOK, Screen: screen(sportsbookSettings, () => import('./projects/sportsbook/Settings.jsx')), tab: 'Settings', adminOnly: true }],
  [projectById[TRACKER].home, { project: TRACKER, Screen: lazy(() => import('./projects/performance/Tracker.jsx')) }],
  [projectById[PHASE1].home, { project: PHASE1, Screen: screen(projectById[PHASE1].home, () => import('./projects/tipico-phase-1/Tipico.jsx')) }],
  [projectById[PHASE2].home, { project: PHASE2, Screen: screen(projectById[PHASE2].home, () => import('./projects/tipico-phase-2/Phase2.jsx')) }],
]);

export default function App() {
  const path = pagePath(location.pathname);
  if (path === '/login') return <Login />;
  const { project, Screen, adminOnly, layout } = screens.get(path) ?? screens.get('/');
  return <Workspace project={project} adminOnly={adminOnly}>
    {({ me, allowed }) => <main className={layout}>
      {project === SPORTSBOOK && <nav className="ws-subnav" aria-label="Sportsbook">
        {[...screens].filter(([, item]) => item.tab && (!item.adminOnly || me.isAdmin)).map(([url, item]) =>
          <a href={url} key={url} className={path === url ? 'active' : ''} aria-current={path === url ? 'page' : undefined}>{item.tab}</a>)}
      </nav>}
      <Suspense fallback={<p role="status">Loading…</p>}><Screen allowed={allowed} me={me}/></Suspense>
    </main>}
  </Workspace>;
}
