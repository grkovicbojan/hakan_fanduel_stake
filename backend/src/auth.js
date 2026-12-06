// HTTP Basic auth for the whole site, and which pages each login may open.
//
// Logins: the admin (ADMIN_USER + ADMIN_PASSWORD) sees everything and manages users; users from the
// database see the pages the admin chose. Without ADMIN_USER, the older shared APP_PASSWORD (any user
// name) still works and counts as admin. The server refuses to listen on a public address without a login.
// Wrong guesses are limited per client address, so a short password can't simply be tried over and over.
import crypto from 'node:crypto';
import { ALL_PAGES, PAGES } from './users.js';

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
    res.set('WWW-Authenticate', 'Basic realm="BetBurger API test", charset="UTF-8"').status(401).send('Login required');
  };
}

/** Which page a request belongs to: a page id, 'admin', 'any' (every logged-in user) or 'fanduel' (either FanDuel page). */
export function pageOf(path) {
  if (path === '/api/me') return 'any';
  if (path === '/api/admin' || path.startsWith('/api/admin/')) return 'admin';
  if (path === '/api' || path.startsWith('/api/')) return 'betburger';
  // Remote control of the browser extensions (start / stop) and FanDuel's Settings: admin only.
  if (path.startsWith('/fanduel-api/ext/') || path === '/fanduel-api/ext') return 'admin';
  if (path.startsWith('/fanduel-api/setting/') || path === '/fanduel-api/setting') return 'admin';
  if (path.startsWith('/fanduel-api/lines/') || path === '/fanduel-api/lines') return 'fanduel-tipico';
  if (path === '/fanduel-api' || path.startsWith('/fanduel-api/')) return 'fanduel-sportsbook';
  // Browser extensions (page and download files): admin only, for every sub-project.
  if (/^\/fanduel\/extension(-pack)?(\/|$)/.test(path)) return 'admin';
  if (/^\/fanduel\/settings(\/|$)/.test(path)) return 'admin';
  if (path === '/fanduel/tipico' || path.startsWith('/fanduel/tipico/')) return 'fanduel-tipico';
  if (path.startsWith('/fanduel/assets/')) return 'fanduel';
  if (path === '/fanduel' || path.startsWith('/fanduel/')) return 'fanduel-sportsbook';
  return 'betburger';
}

export function mayOpen(user, page) {
  if (user.isAdmin || page === 'any') return true;
  if (page === 'admin') return false;
  if (page === 'fanduel') return user.pages.some(p => p.startsWith('fanduel-'));
  return user.pages.includes(page);
}

/** First page this user may open, for redirects; null if none. */
export const homeOf = user => PAGES.find(p => mayOpen(user, p.id))?.home ?? null;

/** Answers 403 (API) or sends the user to a page they may open (browser). */
export function pageAccess() {
  return (req, res, next) => {
    const page = pageOf(req.path);
    if (mayOpen(req.user, page)) return next();
    const home = homeOf(req.user);
    const wantsPage = req.method === 'GET' && !req.path.includes('api') && (req.headers.accept ?? '').includes('text/html');
    if (wantsPage && home && home !== req.path) return res.redirect(302, home);
    if (wantsPage) return res.status(403).type('text').send('Your account has no pages yet. Ask the admin.');
    res.status(403).json({ error: 'Your account may not open this page.' });
  };
}

export function isLoopback(host) {
  return ['127.0.0.1', '::1', 'localhost'].includes(host);
}
