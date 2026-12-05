import express from 'express';
import { all, one } from './db.js';
import { bookmakerName, entities, marketLabel, sportName } from './entities.js';
import { KINDS, feedLabel, validateBudget, validateFeeds } from './feeds.js';
import { buildReport, spotCheckRow } from './report.js';
import { analyseSpotCheck, validateSpotCheck } from './spotcheck.js';
import { csv, iso } from './util.js';
import { PAGES, UserInputError } from './users.js';

class UserError extends Error {}

// Validation errors become 400 with their message; anything else is a 500.
const route = fn => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (e) {
    if (e instanceof UserError || e.userError) return res.status(400).json({ error: e.message });
    next(e);
  }
};
// Marks errors thrown while checking the input (not database errors) as the user's.
const userError = fn => (...args) => {
  try { return fn(...args); } catch (e) { e.userError = true; throw e; }
};

function oppView(r) {
  return {
    key: r.key,
    feedId: r.feed_id,
    kind: r.kind,
    mode: r.mode,
    eventName: r.event_name,
    league: r.league,
    sport: sportName(r.sport_id),
    eventStartMs: r.event_start_ms,
    market: r.market_label,
    targetBookmaker: bookmakerName(r.target_bk),
    targetOdds: r.target_odds,
    referenceBookmaker: bookmakerName(r.reference_bk),
    referenceOdds: r.reference_odds,
    referenceKind: r.reference_kind,
    percentFirst: r.percent_first,
    percentLast: r.percent_last,
    percentMax: r.percent_max,
    bbCreatedMs: r.bb_created_ms,
    bbUpdatedMs: r.bb_updated_ms,
    firstSeenMs: r.first_seen_ms,
    lastSeenMs: r.last_seen_ms,
    goneMs: r.gone_ms,
    seenPolls: r.seen_polls,
    link: r.direct_link,
    checkMismatch: Boolean(r.check_mismatch),
  };
}

export function apiRouter({ db, store, poller, config, clock, users }) {
  const r = express.Router();
  r.use(express.json({ limit: '100kb' }));

  // Who is logged in and which pages they may open (the pages use it to hide menu items).
  r.get('/me', (req, res) => {
    const u = req.user ?? { name: 'local', isAdmin: true, pages: PAGES.map(p => p.id) };
    res.json({ name: u.name, isAdmin: u.isAdmin, pages: u.isAdmin ? PAGES.map(p => p.id) : u.pages });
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
    res.json({ pages: PAGES.map(({ id, label }) => ({ id, label })), users: await users.list() });
  }));
  r.put('/admin/users/:name', adminRoute(async (req, res) => {
    const name = String(req.params.name).trim().toLowerCase();
    if (config.login?.user && name === config.login.user.toLowerCase()) throw new UserError('That name is the admin login from .env.');
    res.json(await users.save(name, { pages: req.body?.pages, password: req.body?.password }));
  }));
  r.delete('/admin/users/:name', adminRoute(async (req, res) => {
    if (!(await users.remove(req.params.name))) return res.status(404).json({ error: 'No such user' });
    res.json({ ok: true });
  }));

  const range = q => {
    const toMs = q.to ? Number(q.to) : Date.now();
    const fromMs = q.from ? Number(q.from) : 0;
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) throw new UserError('from and to must be millisecond timestamps, from before to');
    return { fromMs, toMs };
  };

  const reportMeta = () => ({
    mock: config.mock,
    clock,
    budget: poller.limits,
    feeds: poller.feeds.map(f => ({ ...f, label: feedLabel(f) })),
    apiHosts: { prematch: config.prematchUrl, live: config.liveUrl },
    tool: 'betburger-api-test 0.1.0',
    times: 'All times UTC (ISO 8601).',
  });

  r.get('/status', route(async (req, res) => {
    const db_ = await one(db, `SELECT (SELECT COUNT(*) FROM polls) AS "polls", (SELECT COUNT(*) FROM opportunities) AS "opportunities",
      (SELECT COUNT(*) FROM spot_checks) AS "spotChecks", (SELECT MIN(sent_ms) FROM polls) AS "firstPollMs",
      (SELECT COALESCE(SUM(pg_total_relation_size(c.oid)), 0)::bigint FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema() AND c.relkind = 'r') AS "bytes"`);
    const events = await all(db, 'SELECT at_ms, level, message FROM events_log ORDER BY id DESC LIMIT 200');
    res.json({
      mock: config.mock,
      serverTime: Date.now(),
      clock,
      ...poller.status(),
      db: db_,
      events: events.map(e => ({ atMs: e.at_ms, level: e.level, message: e.message })),
    });
  }));

  r.post('/token', route(async (req, res) => {
    const token = req.body?.token;
    if (typeof token !== 'string' || token.length > 500) throw new UserError('Paste the token as text');
    await poller.setToken(token);
    res.json({ tokenStatus: poller.tokenStatus });
  }));

  r.post('/polling', route(async (req, res) => {
    await poller.setRunning(Boolean(req.body?.running));
    res.json({ running: poller.running });
  }));

  r.get('/settings', route((req, res) => {
    res.json({ feeds: poller.feeds.map(f => ({ ...f, label: feedLabel(f) })), budget: poller.limits, sorts: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.sorts])) });
  }));

  r.put('/settings', route(async (req, res) => {
    // Check both before saving either.
    const budget = req.body?.budget && userError(validateBudget)(req.body.budget);
    const feeds = req.body?.feeds && userError(validateFeeds)(req.body.feeds);
    if (budget) await poller.setBudget(budget);
    if (feeds) await poller.setFeeds(feeds);
    res.json({ feeds: poller.feeds, budget: poller.limits });
  }));

  r.get('/opportunities', route(async (req, res) => {
    const where = [];
    const args = [];
    const arg = x => { args.push(x); return `$${args.length}`; };
    const open = req.query.state !== 'all';
    if (open) where.push(`gone_ms IS NULL AND last_seen_ms > ${arg(Date.now() - 5 * 60_000)}`);
    if (req.query.feed) where.push(`feed_id = ${arg(String(req.query.feed))}`);
    if (req.query.q) {
      const like = arg(`%${String(req.query.q).slice(0, 100).replace(/[\\%_]/g, c => `\\${c}`)}%`);
      where.push(`(event_name ILIKE ${like} OR league ILIKE ${like} OR market_label ILIKE ${like})`);
    }
    if (req.query.around) {
      const t = Number(req.query.around);
      const w = Math.min(Number(req.query.windowMin) || 10, 240) * 60_000;
      if (!Number.isFinite(t)) throw new UserError('around must be a millisecond timestamp');
      where.push(`first_seen_ms <= ${arg(t + w)} AND last_seen_ms >= ${arg(t - w)}`);
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 300, 1), 2000);
    const rows = await all(db, `SELECT * FROM opportunities ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ${open ? 'percent_last DESC' : 'last_seen_ms DESC'} LIMIT ${arg(limit)}`, args);
    res.json({ items: rows.map(oppView) });
  }));

  r.get('/opportunities/:key', route(async (req, res) => {
    const row = await one(db, 'SELECT * FROM opportunities WHERE key = $1', [req.params.key]);
    if (!row) return res.status(404).json({ error: 'Not found' });
    const changes = await all(db, 'SELECT at_ms, percent, target_odds, reference_odds FROM opportunity_changes WHERE key = $1 ORDER BY at_ms', [req.params.key]);
    const snapshot = row.snapshot ?? null;
    const legs = snapshot?.legs?.map(l => ({ ...l, bookmaker: bookmakerName(l.bookmakerId), market: marketLabel(l.marketType, l.param, row.sport_id, l.period) }));
    res.json({ ...oppView(row), snapshot, legs, changes });
  }));

  r.get('/report', route(async (req, res) => {
    const { fromMs, toMs } = range(req.query);
    res.json(await buildReport({ db, feeds: poller.feeds, fromMs, toMs, meta: reportMeta() }));
  }));

  r.get('/spot-checks', route(async (req, res) => {
    const { fromMs, toMs } = range(req.query);
    const rows = await all(db, 'SELECT * FROM spot_checks WHERE checked_ms BETWEEN $1 AND $2 ORDER BY checked_ms DESC', [fromMs, toMs]);
    res.json({ items: rows.map(spotCheckRow) });
  }));

  r.post('/spot-checks', route(async (req, res) => {
    const c = userError(validateSpotCheck)(req.body ?? {}, Date.now());
    const a = analyseSpotCheck(c);
    const row = await one(db, `INSERT INTO spot_checks(created_ms, checked_ms, mode, sport, event, market, pinnacle_odds, pinnacle_other_odds,
      soft_bookmaker, soft_odds, fair_odds, margin_pct, expected, found, opportunity_key, note)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
    [Date.now(), c.checkedMs, c.mode, c.sport, c.event, c.market, c.pinnacleOdds, JSON.stringify(c.pinnacleOtherOdds),
      c.softBookmaker, c.softOdds, a.fairOdds, a.marginPct, a.expected, c.found, c.opportunityKey, c.note]);
    res.status(201).json(spotCheckRow(row));
  }));

  r.delete('/spot-checks/:id', route(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new UserError('Bad spot check id');
    await db.query('DELETE FROM spot_checks WHERE id = $1', [id]);
    res.json({ ok: true });
  }));

  r.get('/entities/bookmakers', route((req, res) => {
    res.json(Object.entries(entities().bookmakers).map(([id, name]) => ({ id: Number(id), name })));
  }));

  // Exports for the test report. They contain no token.
  const download = (res, name, type, body) => {
    res.set('Content-Disposition', `attachment; filename="${name}"`).type(type).send(body);
  };

  r.get('/export/report.json', route(async (req, res) => {
    const { fromMs, toMs } = range(req.query);
    download(res, 'betburger-test-report.json', 'application/json', JSON.stringify(await buildReport({ db, feeds: poller.feeds, fromMs, toMs, meta: reportMeta() }), null, 2));
  }));

  r.get('/export/opportunities.csv', route(async (req, res) => {
    const { fromMs, toMs } = range(req.query);
    const rows = (await all(db, 'SELECT * FROM opportunities WHERE first_seen_ms BETWEEN $1 AND $2 ORDER BY first_seen_ms', [fromMs, toMs])).map(oppView);
    download(res, 'opportunities.csv', 'text/csv', csv(rows, [
      { label: 'feed', value: o => o.feedId }, { label: 'type', value: o => o.kind }, { label: 'mode', value: o => o.mode },
      { label: 'sport', value: o => o.sport }, { label: 'league', value: o => o.league }, { label: 'event', value: o => o.eventName },
      { label: 'event_start_utc', value: o => iso(o.eventStartMs) }, { label: 'market', value: o => o.market },
      { label: 'bookmaker', value: o => o.targetBookmaker }, { label: 'odds', value: o => o.targetOdds },
      { label: 'reference', value: o => o.referenceBookmaker }, { label: 'reference_odds', value: o => o.referenceOdds },
      { label: 'reference_kind', value: o => o.referenceKind }, { label: 'percent_first', value: o => o.percentFirst },
      { label: 'percent_max', value: o => o.percentMax }, { label: 'bb_created_utc', value: o => iso(o.bbCreatedMs) },
      { label: 'first_seen_utc', value: o => iso(o.firstSeenMs) }, { label: 'last_seen_utc', value: o => iso(o.lastSeenMs) },
      { label: 'gone_utc', value: o => iso(o.goneMs) }, { label: 'seen_requests', value: o => o.seenPolls },
      { label: 'age_at_first_sight_s', value: o => (o.bbCreatedMs ? (o.firstSeenMs - o.bbCreatedMs) / 1000 : null) },
      { label: 'percent_check_mismatch', value: o => (o.checkMismatch ? 1 : 0) }, { label: 'betburger_id', value: o => o.key },
    ]));
  }));

  r.get('/export/requests.csv', route(async (req, res) => {
    const { fromMs, toMs } = range(req.query);
    const rows = await all(db, 'SELECT * FROM polls WHERE sent_ms BETWEEN $1 AND $2 ORDER BY sent_ms', [fromMs, toMs]);
    download(res, 'requests.csv', 'text/csv', csv(rows, [
      { label: 'id', value: p => p.id }, { label: 'feed', value: p => p.feed_id }, { label: 'cycle', value: p => p.cycle_id },
      { label: 'follow_up', value: p => p.seq }, { label: 'sent_utc', value: p => iso(p.sent_ms) },
      { label: 'response_ms', value: p => p.duration_ms }, { label: 'http_status', value: p => p.http_status },
      { label: 'ok', value: p => p.ok }, { label: 'error', value: p => p.error }, { label: 'received', value: p => p.received },
      { label: 'new_in_cycle', value: p => p.new_in_cycle }, { label: 'total_by_filter', value: p => p.total_by_filter },
      { label: 'full_page', value: p => p.full_page }, { label: 'duplicates', value: p => p.duplicates },
      { label: 'invalid', value: p => p.invalid }, { label: 'bytes', value: p => p.bytes }, { label: 'server_date', value: p => p.http_date },
    ]));
  }));

  r.get('/export/spot-checks.csv', route(async (req, res) => {
    const { fromMs, toMs } = range(req.query);
    const rows = (await all(db, 'SELECT * FROM spot_checks WHERE checked_ms BETWEEN $1 AND $2 ORDER BY checked_ms', [fromMs, toMs])).map(spotCheckRow);
    download(res, 'spot-checks.csv', 'text/csv', csv(rows, [
      { label: 'checked_utc', value: s => iso(s.checked_ms) }, { label: 'mode', value: s => s.mode }, { label: 'sport', value: s => s.sport },
      { label: 'event', value: s => s.event }, { label: 'market', value: s => s.market }, { label: 'pinnacle_odds', value: s => s.pinnacle_odds },
      { label: 'pinnacle_other_sides', value: s => s.pinnacleOtherOdds.join(' ') }, { label: 'fair_odds', value: s => s.fairOdds?.toFixed(3) },
      { label: 'margin_pct', value: s => s.marginPct?.toFixed(2) }, { label: 'bookmaker', value: s => s.soft_bookmaker },
      { label: 'bookmaker_odds', value: s => s.soft_odds }, { label: 'expected', value: s => s.expected },
      { label: 'shown_by_betburger', value: s => s.found }, { label: 'opportunity', value: s => s.opportunity_key }, { label: 'note', value: s => s.note },
    ]));
  }));

  return r;
}
