// The browser holds a random bearer token. Only its digest is stored. The
// public device ID is separate and cannot authenticate a request.
import crypto from 'node:crypto';
import express from 'express';
import { loginChecker, isLoopback } from './auth.js';
import { ALL_PAGES } from './users.js';
import { all, one, tx } from './db/portal.js';

const COOKIE = 'odds_session';
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60_000;
const digest = token => crypto.createHash('sha256').update(token).digest('hex');
const tokenOf = req => (req.get('cookie') || '').match(/(?:^|;\s*)odds_session=([a-zA-Z0-9_-]{43})(?:;|$)/)?.[1];
const cookieOptions = req => ({
  path: '/', httpOnly: true, sameSite: 'lax', secure: req.secure || !isLoopback(req.hostname)
});
const clear = (req,res) => res.clearCookie(COOKIE, cookieOptions(req));
const unauthorized = res => res.status(401).json({ error: 'Please sign in again.' });

export function throttledLogin(check, now = Date.now) {
  const failures = new Map();
  return async (ip, name, password) => {
    const time = now();
    let f = failures.get(ip);
    if (f && f.until <= time) { failures.delete(ip); f = null; }
    if (f?.count >= MAX_FAILURES) return { retry: Math.ceil((f.until - time) / 1000) };
    if (!f) {
      if (failures.size >= 10000) failures.delete(failures.keys().next().value);
      f = { count: 0, until: time + WINDOW_MS };
      failures.set(ip, f);
    }
    f.count++;
    const user = await check(name, password);
    if (user) failures.delete(ip);
    return { user };
  };
}

export function mountSessions(app, config, users) {
  const db = users.db;
  const admin = config.login.user || 'admin';
  // Bind admin cookies to the current login configuration. Rotating the
  // configured password invalidates the old authentication tokens.
  const adminDigest = token => crypto.createHmac('sha256', config.login.password).update(token).digest('hex');
  const hashes = token => [digest(token), adminDigest(token)];
  const check = throttledLogin(loginChecker(config.login, users));
  const lifetime = config.sessionHours * 3600000;

  // No cross-origin forms, including login/logout. The portal has no CORS
  // middleware; the separate extension listener does not accept site cookies.
  app.use((req,res,next) => {
    res.set('Cache-Control','private, no-store');
    if (!['GET','HEAD'].includes(req.method)) {
      const site = req.get('sec-fetch-site');
      if (req.get('x-portal-request') !== '1' || (site && site !== 'same-origin')) {
        return res.status(403).json({ error: 'Use the signed-in website to submit changes.' });
      }
    }
    next();
  });

  app.post('/api/login', express.json({ limit:'8kb' }), async (req,res) => {
    const { name, password } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ error:'Enter a user name and password.' });
    }
    const { user, retry } = await check(req.ip, name.trim(), password);
    if (retry) return res.set('Retry-After', String(retry)).status(429).json({ error: 'Too many attempts. Try again later.' });
    if (!user) return res.status(401).json({ error:'Incorrect user name or password.' });
    const token = crypto.randomBytes(32).toString('base64url');
    const old = tokenOf(req);
    const removed = await tx(db, async client => {
      const stale = await all(client, 'DELETE FROM portal_sessions WHERE expires_at <= now() OR token_hash=ANY($1::text[]) RETURNING id',
        [old ? hashes(old) : []]);
      // Do not create a session if a concurrent reset/deletion replaced the
      // credential between password verification and this transaction.
      if (!user.isAdmin) {
        const current = await one(client, 'SELECT password_hash FROM users WHERE name=$1 FOR SHARE', [user.name]);
        if (!current || current.password_hash !== user.passwordHash) return null;
      }
      await client.query(`INSERT INTO portal_sessions (id, token_hash, account, is_admin, agent, expires_at)
        VALUES ($1,$2,$3,$4,$5,now()+$6::bigint*interval '1 millisecond')`,
        [crypto.randomUUID(), user.isAdmin ? adminDigest(token) : digest(token), user.name, user.isAdmin,
          (req.get('user-agent') || '').slice(0, 300), lifetime]);
      return stale;
    });
    if (!removed) return unauthorized(res);
    users.notifyEnded(removed);
    res.cookie(COOKIE,token,{...cookieOptions(req),maxAge:lifetime}).json({ ok:true });
  });

  app.use(async (req,res,next) => {
    const token = tokenOf(req);
    const row = token && await one(db, `SELECT s.id,s.account,s.is_admin,s.expires_at,s.last_seen_at,u.pages
      FROM portal_sessions s LEFT JOIN users u ON u.name=s.account
      WHERE s.expires_at>now() AND
        ((NOT s.is_admin AND s.token_hash=$1 AND u.password_hash IS NOT NULL) OR
         (s.is_admin AND s.token_hash=$2 AND s.account=$3))`, [...hashes(token), admin]);
    if (req.path === '/login' && req.method === 'GET') {
      if (row) return res.redirect(302, '/');
      return next();
    }
    if (!row) {
      if (req.method === 'GET' && !/^\/(?:api|fanduel-api)(?:\/|$)/i.test(req.path) &&
          req.accepts(['json','html']) === 'html') {
        return res.redirect(302, '/login?next=' + encodeURIComponent(req.originalUrl));
      }
      return unauthorized(res);
    }
    if (Date.now() - row.last_seen_at.getTime() > 60000) {
      await db.query('UPDATE portal_sessions SET last_seen_at=now() WHERE id=$1', [row.id]);
    }
    req.session = { id:row.id, expiresAt:row.expires_at };
    req.user = { name:row.account, isAdmin:row.is_admin, pages:row.is_admin ? ALL_PAGES : row.pages };
    next();
  });

  app.get('/api/sessions', async (req,res) => {
    const sessions = await all(db, `SELECT id,agent,created_at AS "createdAt",last_seen_at AS "lastSeenAt",
      expires_at AS "expiresAt", id=$3 AS current FROM portal_sessions
      WHERE account=$1 AND is_admin=$2 AND expires_at>now() ORDER BY current DESC,last_seen_at DESC`,
      [req.user.name,req.user.isAdmin,req.session.id]);
    res.json({ sessions });
  });
  const signOut = allDevices => async (req,res) => {
    const id = allDevices ? null : req.params.id ?? req.session.id;
    if (id && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return res.sendStatus(400);
    const removed = await all(db, `DELETE FROM portal_sessions WHERE account=$1 AND is_admin=$2
      AND ($3::uuid IS NULL OR id=$3) RETURNING id`, [req.user.name,req.user.isAdmin,id]);
    users.notifyEnded(removed);
    const signedOut = allDevices || removed.some(r => r.id === req.session.id);
    if (signedOut) clear(req,res);
    res.json({ signedOut });
  };
  app.post('/api/logout', signOut(false));
  app.post('/api/logout-all', signOut(true));
  app.delete('/api/sessions/:id', signOut(false));
}
