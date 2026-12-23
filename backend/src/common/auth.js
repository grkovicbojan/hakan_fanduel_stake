// HTTP Basic auth for the whole site, and which pages each login may open.
//
// Logins: the admin (ADMIN_USER + ADMIN_PASSWORD) sees everything and manages users; users from the
// database see the pages the admin chose. Without ADMIN_USER, the older shared APP_PASSWORD (any user
// name) still works and counts as admin. The server refuses to listen on a public address without a login.
// Wrong guesses are limited per client address, so a short password can't simply be tried over and over.
import crypto from 'node:crypto';
import { BETBURGER, SPORTSBOOK, PHASE1, PHASE2, canAccess, pagePath, projects, sportsbookSettings } from '../../../shared/projects.mjs';
import { ALL_PAGES } from './users.js';

const digest = s => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60_000;

/**
 * @param {{ user: string, password: string }} login  admin login from .env (user '' = any name)
 * @param {{ verify(name, password): Promise<object|null> }} [users]
 * @returns {(name: string, password: string) => Promise<{ name, isAdmin, pages } | null>}
 */
export function loginChecker(login, users) {
  return async (name, password) => {
    // Both compared every time, so the reply time doesn't tell which one was wrong.
    const nameOk = !login.user || same(name, login.user);
    if (same(password, login.password) && nameOk) return { name: login.user || 'admin', isAdmin: true, pages: ALL_PAGES };
    return users ? users.verify(name, password) : null;
  };
}

/** Sets req.user, or answers 401 (429 after too many wrong logins from one address). */
export function basicAuth(check, now = () => Date.now()) {
  const failures = new Map(); // ip -> { count, firstMs }

  return async (req, res, next) => {
    const t = now();
    const ip = req.ip ?? 'unknown';
    let f = failures.get(ip);
    if (f && t - f.firstMs > WINDOW_MS) { failures.delete(ip); f = undefined; }
    if (f && f.count >= MAX_FAILURES) {
      res.set('Retry-After', String(Math.ceil((f.firstMs + WINDOW_MS - t) / 1000)));
      return res.status(429).send('Too many wrong passwords. Try again later.');
    }

    const header = req.headers.authorization ?? '';
    if (header.startsWith('Basic ')) {
      const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      let user = null;
      try {
        user = await check(sep < 0 ? '' : decoded.slice(0, sep), decoded.slice(sep + 1));
      } catch (e) {
        return next(e);
      }
      if (user) {
        req.user = user;
        return next();
      }
      if (failures.size > 10_000) failures.clear();
      failures.set(ip, { count: (f?.count ?? 0) + 1, firstMs: f?.firstMs ?? t });
    }
    res.set('WWW-Authenticate', 'Basic realm="Odds Monitor", charset="UTF-8"').status(401).send('Login required');
  };
}

const within = (path, prefix) => path === prefix || path.startsWith(prefix + '/');

// Match the same paths as Express, including case and trailing slash variants.
// Check the narrower Phase 2 API namespace before the Phase 1 prefix.
export function pageOf(rawPath) {
  const path = pagePath(rawPath);
  if (path === '/' || path === '/index.html' || path === '/api/me' || within(path, '/assets')) return 'any';
  if (within(path, '/admin') || within(path, '/api/admin') || path === sportsbookSettings) return 'admin';
  if (within(path, '/api')) return BETBURGER;
  if (within(path, '/fanduel-api/ext') || within(path, '/fanduel-api/setting') ||
      within(path, '/fanduel/extension-pack') || within(path, '/fanduel/extension') ||
      within(path, '/fanduel/settings')) return 'admin';
  if (within(path, '/fanduel-api/lines/phase-2') || path === '/fanduel/tipico/phase-2-push.js') return PHASE2;
  if (within(path, '/fanduel-api/lines')) return PHASE1;
  if (within(path, '/fanduel-api')) return SPORTSBOOK;
  return projects.find(p => within(path, p.home))?.id ?? 'unknown';
}

export function mayOpen(user, page) {
  if (page === 'unknown') return false;
  if (user.isAdmin || page === 'any') return true;
  if (page === 'admin') return false;
  return canAccess(user, page);
}

export function pageAccess() {
  return (req, res, next) => {
    // Project routes, proxy paths and static filenames use plain ASCII. Reject
    // alternative path encodings before the static server or proxy can decode them.
    if (!/^\/api\/opportunities\/[^/]+$/i.test(req.path) &&
        (/[\\%]/.test(req.path) || req.path.includes('//') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(req.path))) {
      return res.sendStatus(400);
    }
    const page = pageOf(req.path);
    if (page === 'unknown') return res.sendStatus(404);
    if (mayOpen(req.user, page)) return next();
    const wantsPage = req.method === 'GET' && !/^\/(?:api|fanduel-api)(?:\/|$)/i.test(req.path)
      && (req.headers.accept ?? '').includes('text/html');
    if (wantsPage) return res.redirect(302, '/');
    res.status(403).json({ error: 'Your account does not have access to this project.' });
  };
}

export function isLoopback(host) {
  return ['127.0.0.1', '::1', 'localhost'].includes(host);
}
