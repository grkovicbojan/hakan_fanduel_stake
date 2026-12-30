import express from 'express';
import { PAGES, UserInputError } from './users.js';
import { route, UserError } from './http.js';

export function accountRouter({ users, config, bots, collectorNotice }) {
  const r = express.Router();
  // Who is logged in and which pages they may open (the pages use it to hide menu items).
  r.get('/me', (req, res) => {
    const u = req.user ?? { name: 'local', isAdmin: true, pages: PAGES.map(p => p.id) };
    const warning = u.isAdmin && collectorNotice?.();
    res.set('Cache-Control', 'private, no-store').json({ ...(warning ? { collectorWarning:warning } : {}), name: u.name, isAdmin: u.isAdmin, ...(req.session ? { sessionId: req.session.id } : {}), pages: u.isAdmin ? PAGES.map(p => p.id) : u.pages });
  });

  // Users and their pages. Admin only (enforced in auth.js pageAccess for every /api/admin path).
  const adminRoute = fn => route(async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof UserInputError) throw new UserError(e.message);
      throw e;
    }
  });
  r.get('/admin/users', adminRoute(async (req, res) => {
    res.set('Cache-Control', 'private, no-store').json({ pages: PAGES.map(({ id, label }) => ({ id, label })), users: await users.list() });
  }));
  r.put('/admin/users/:name', adminRoute(async (req, res) => {
    const name = String(req.params.name).trim().toLowerCase();
    if (config.login?.user && name === config.login.user.toLowerCase()) throw new UserError('That name is the admin login from .env.');
    res.json(await users.save(name, { pages: req.body?.pages, password: req.body?.password }));
  }));
  r.put('/admin/users/:name/channels', adminRoute(async (req,res) => {
    res.json(await users.setChannels(req.params.name, req.body));
  }));
  r.post('/admin/users/:name/logout', adminRoute(async (req, res) => {
    const ended = await users.endSessions(req.params.name);
    users.notifyEnded(ended);
    res.json({ count: ended.length });
  }));
  r.delete('/admin/users/:name', adminRoute(async (req, res) => {
    if (!(await users.remove(req.params.name))) return res.status(404).json({ error: 'No such user' });
    res.json({ ok: true });
  }));

  // The unnamed route is the administrator's own bot, not a shared fallback.
  const botRoutes = ['/admin/telegram', '/admin/telegram/:name'];
  r.use('/admin', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!req.user?.isAdmin) return res.sendStatus(403);
    next();
  });
  r.get('/admin/telegram-access', adminRoute(async (req,res) => {
    res.set('Cache-Control','private, no-store').json(await bots.members());
  }));
  r.put('/admin/telegram-access/:name', adminRoute(async (req,res) => {
    res.set("Cache-Control","private, no-store").json(await bots.grant(req.params.name, req.body?.enabled));
  }));
  r.get('/admin/destinations', adminRoute(async (req,res) => res.json(await bots.inventory())));
  r.get('/admin/whatsapp', adminRoute(async (req,res) => res.json(await bots.whatsapp.list())));
  r.put('/admin/whatsapp/:id', adminRoute(async (req,res) => res.json(await bots.whatsapp.update(req.params.id,req.body ?? {}))));
  r.delete('/admin/whatsapp/:id', adminRoute(async (req,res) => res.json(await bots.whatsapp.update(req.params.id))));
  r.get('/admin/notifications', adminRoute(async (req,res) => res.json(await bots.history.list(req.query))));
  r.post('/admin/notifications/:id/retry', adminRoute(async (req,res) => {
    if (req.body?.confirmed !== true) throw new UserError('Confirm the retry first.');
    await bots.retry(req.params.id);
    res.json({sent:true});
  }));
  r.post('/admin/telegram/:name/member',adminRoute(async(req,res)=>{
    res.json(await bots.groupMember(req.body,req.params.name));
  }));
  r.get(botRoutes, adminRoute(async (req, res) => {
    res.json(await bots.settings(req.params.name));
  }));
  r.put(botRoutes, adminRoute(async (req, res) => {
    res.json(await bots.save(req.params.name, req.body));
  }));
  r.delete(botRoutes, adminRoute(async (req, res) => {
    res.json(await bots.remove(req.params.name));
  }));
  r.post('/admin/telegram/lookup', adminRoute(async (req, res) => {
    res.json(await bots.findChat(req.body));
  }));
  r.post(botRoutes.map(path => path + '/test'), adminRoute(async (req, res) => {
    if (req.body?.confirmed !== true) throw new UserError('Confirm the test message first.');
    await bots.deliver(req.params.name, 'Odds Monitor\nTelegram test message. No action required.');
    res.json({ sent: true });
  }));

  return r;
}
