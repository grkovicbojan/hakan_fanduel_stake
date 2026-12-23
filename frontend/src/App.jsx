import { lazy, Suspense } from 'react';
import { Login } from './common/Session.jsx';
import { Workspace } from './common/Workspace.jsx';
import Projects from './common/Projects.jsx';
import {
  BETBURGER, PHASE1, PHASE2, SPORTSBOOK, adminExtensions, adminUsers, pagePath, projectById,
  sportsbookAlerts, sportsbookSettings
} from '../../shared/projects.mjs';

const screens = new Map([
  ['/', { Screen: Projects, layout: 'project-home' }],
  [adminUsers, { Screen: lazy(() => import('./common/Users.jsx')), adminOnly: true, layout: 'project-admin' }],
  [adminExtensions, { Screen: lazy(() => import('./common/Extension.jsx')), adminOnly: true }],
  [projectById[BETBURGER].home, { project: BETBURGER, Screen: lazy(() => import('./projects/betburger/BetBurger.jsx')) }],
  [projectById[SPORTSBOOK].home, { project: SPORTSBOOK, Screen: lazy(() => import('./projects/sportsbook/Dashboard.jsx')), tab: 'Dashboard' }],
  [sportsbookAlerts, { project: SPORTSBOOK, Screen: lazy(() => import('./projects/sportsbook/Alert.jsx')), tab: 'Alerts' }],
  [sportsbookSettings, { project: SPORTSBOOK, Screen: lazy(() => import('./projects/sportsbook/Settings.jsx')), tab: 'Settings', adminOnly: true }],
  [projectById[PHASE1].home, { project: PHASE1, Screen: lazy(() => import('./projects/tipico-phase-1/Tipico.jsx')) }],
  [projectById[PHASE2].home, { project: PHASE2, Screen: lazy(() => import('./projects/tipico-phase-2/Phase2.jsx')) }],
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
      <Suspense fallback={<p role="status">Loading…</p>}><Screen allowed={allowed}/></Suspense>
    </main>}
  </Workspace>;
}
