import express from 'express';
import path from 'node:path';
import { projects, adminExtensions, adminUsers, legacyPaths, sportsbookAlerts, sportsbookSettings } from '../../../shared/projects.mjs';

export function mountSite(app, { frontendDist, extensionDist }) {
  for (const [old, current] of legacyPaths) {
    app.get(old, (req, res) => {
      const query = req.originalUrl.indexOf('?');
      res.redirect(302, current + (query === -1 ? '' : req.originalUrl.slice(query)));
    });
  }
  const pages = ['/', '/index.html', adminUsers, adminExtensions, sportsbookAlerts, sportsbookSettings,
    ...projects.map(project => project.home)];
  app.get(pages, (req, res) => {
    res.set('Cache-Control', 'private, no-store').sendFile(path.join(frontendDist, 'index.html'));
  });
  app.use('/assets', express.static(path.join(frontendDist, 'assets')));
  // Preserve the registered worker URL and scope so existing subscriptions survive the move.
  app.get('/fanduel/tipico/phase-2-push.js', (req, res) =>
    res.sendFile(path.join(frontendDist, 'tipico', 'phase-2-push.js')));
  // These bundles contain collector credentials. Never place them in Vite's static tree.
  app.use('/fanduel/extension-pack', express.static(extensionDist, {
    redirect: false,
    setHeaders: res => res.set('Cache-Control', 'private, no-store')
  }));
}
