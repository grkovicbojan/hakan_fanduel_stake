import fs from 'node:fs';
import express from 'express';
import { bookmakerName, entities, marketLabel, sportName } from './entities.js';
import { KINDS, feedLabel } from './feeds.js';
import { buildReport, spotCheckRow } from './report.js';
import { analyseSpotCheck, validateSpotCheck } from './spotcheck.js';
import { csv, iso } from './util.js';

class UserError extends Error {}

// Validation errors become 400 with their message; anything else is a 500.
const route = fn => (req, res, next) => {
  try {
    fn(req, res);
  } catch (e) {
    if (e instanceof UserError || e.userError) return res.status(400).json({ error: e.message });
    next(e);
  }
};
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

function fileSize(file) {
  try { return fs.statSync(file).size; } catch { return 0; }
}

export function apiRouter({ db, store, poller, config, clock }) {
  const r = express.Router();
  r.use(express.json({ limit: '100kb' }));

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

  r.get('/status', route((req, res) => {
    const counts = db.prepare(`SELECT (SELECT COUNT(*) FROM polls) AS polls, (SELECT COUNT(*) FROM opportunities) AS opportunities,
      (SELECT COUNT(*) FROM spot_checks) AS spotChecks, (SELECT MIN(sent_ms) FROM polls) AS firstPollMs`).get();
    const events = db.prepare('SELECT at_ms, level, message FROM events_log ORDER BY id DESC LIMIT 200').all();
    res.json({
      mock: config.mock,
      serverTime: Date.now(),
      clock,
      ...poller.status(),
      db: { bytes: fileSize(config.dbFile) + fileSize(`${config.dbFile}-wal`), ...counts },
      events: events.map(e => ({ atMs: e.at_ms, level: e.level, message: e.message })),
    });
  }));

  r.post('/token', route((req, res) => {
    const token = req.body?.token;
    if (typeof token !== 'string' || token.length > 500) throw new UserError('Paste the token as text');
    poller.setToken(token);
    res.json({ tokenStatus: poller.tokenStatus });
  }));

  r.post('/polling', route((req, res) => {
    poller.setRunning(Boolean(req.body?.running));
    res.json({ running: poller.running });
  }));

  r.get('/settings', route((req, res) => {
    res.json({ feeds: poller.feeds.map(f => ({ ...f, label: feedLabel(f) })), budget: poller.limits, sorts: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.sorts])) });
  }));

  r.put('/settings', route((req, res) => {
    if (req.body?.budget) userError(b => poller.setBudget(b))(req.body.budget);
    if (req.body?.feeds) userError(f => poller.setFeeds(f))(req.body.feeds);
    res.json({ feeds: poller.feeds, budget: poller.limits });
  }));

  r.get('/opportunities', route((req, res) => {
    const where = [];
    const args = [];
    const open = req.query.state !== 'all';
    if (open) { where.push('gone_ms IS NULL AND last_seen_ms > ?'); args.push(Date.now() - 5 * 60_000); }
    if (req.query.feed) { where.push('feed_id = ?'); args.push(String(req.query.feed)); }
    if (req.query.q) {
      const like = `%${String(req.query.q).slice(0, 100)}%`;
      where.push('(event_name LIKE ? OR league LIKE ? OR market_label LIKE ?)');
      args.push(like, like, like);
    }
    if (req.query.around) {
      const t = Number(req.query.around);
      const w = Math.min(Number(req.query.windowMin) || 10, 240) * 60_000;
      if (!Number.isFinite(t)) throw new UserError('around must be a millisecond timestamp');
      where.push('first_seen_ms <= ? AND last_seen_ms >= ?');
      args.push(t + w, t - w);
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 300, 1), 2000);
    const rows = db.prepare(`SELECT * FROM opportunities ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ${open ? 'percent_last DESC' : 'last_seen_ms DESC'} LIMIT ?`).all(...args, limit);
    res.json({ items: rows.map(oppView) });
  }));

  r.get('/opportunities/:key', route((req, res) => {
    const row = db.prepare('SELECT * FROM opportunities WHERE key = ?').get(req.params.key);
    if (!row) return res.status(404).json({ error: 'Not found' });
    const changes = db.prepare('SELECT at_ms, percent, target_odds, reference_odds FROM opportunity_changes WHERE key = ? ORDER BY at_ms').all(req.params.key);
    const snapshot = JSON.parse(row.snapshot ?? 'null');
    const legs = snapshot?.legs?.map(l => ({ ...l, bookmaker: bookmakerName(l.bookmakerId), market: marketLabel(l.marketType, l.param, row.sport_id, l.period) }));
    res.json({ ...oppView(row), snapshot, legs, changes });
  }));

  r.get('/report', route((req, res) => {
    const { fromMs, toMs } = range(req.query);
    res.json(buildReport({ db, feeds: poller.feeds, fromMs, toMs, meta: reportMeta() }));
  }));

  r.get('/spot-checks', route((req, res) => {
    const { fromMs, toMs } = range(req.query);
    const rows = db.prepare('SELECT * FROM spot_checks WHERE checked_ms BETWEEN ? AND ? ORDER BY checked_ms DESC').all(fromMs, toMs);
    res.json({ items: rows.map(spotCheckRow) });
  }));

  r.post('/spot-checks', route((req, res) => {
    const c = userError(validateSpotCheck)(req.body ?? {}, Date.now());
    const a = analyseSpotCheck(c);
    const info = db.prepare(`INSERT INTO spot_checks(created_ms, checked_ms, mode, sport, event, market, pinnacle_odds, pinnacle_other_odds,
      soft_bookmaker, soft_odds, fair_odds, margin_pct, expected, found, opportunity_key, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(Date.now(), c.checkedMs, c.mode, c.sport, c.event, c.market, c.pinnacleOdds, JSON.stringify(c.pinnacleOtherOdds),
        c.softBookmaker, c.softOdds, a.fairOdds, a.marginPct, a.expected, c.found, c.opportunityKey, c.note);
    res.status(201).json(spotCheckRow(db.prepare('SELECT * FROM spot_checks WHERE id = ?').get(Number(info.lastInsertRowid))));
  }));

  r.delete('/spot-checks/:id', route((req, res) => {
    db.prepare('DELETE FROM spot_checks WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  }));

  r.get('/entities/bookmakers', route((req, res) => {
    res.json(Object.entries(entities().bookmakers).map(([id, name]) => ({ id: Number(id), name })));
  }));

  // Exports for the test report. They contain no token.
  const download = (res, name, type, body) => {
    res.set('Content-Disposition', `attachment; filename="${name}"`).type(type).send(body);
  };

  r.get('/export/report.json', route((req, res) => {
    const { fromMs, toMs } = range(req.query);
    download(res, 'betburger-test-report.json', 'application/json', JSON.stringify(buildReport({ db, feeds: poller.feeds, fromMs, toMs, meta: reportMeta() }), null, 2));
  }));

  r.get('/export/opportunities.csv', route((req, res) => {
    const { fromMs, toMs } = range(req.query);
    const rows = db.prepare('SELECT * FROM opportunities WHERE first_seen_ms BETWEEN ? AND ? ORDER BY first_seen_ms').all(fromMs, toMs).map(oppView);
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

  r.get('/export/requests.csv', route((req, res) => {
    const { fromMs, toMs } = range(req.query);
    const rows = db.prepare('SELECT * FROM polls WHERE sent_ms BETWEEN ? AND ? ORDER BY sent_ms').all(fromMs, toMs);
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

  r.get('/export/spot-checks.csv', route((req, res) => {
    const { fromMs, toMs } = range(req.query);
    const rows = db.prepare('SELECT * FROM spot_checks WHERE checked_ms BETWEEN ? AND ? ORDER BY checked_ms').all(fromMs, toMs).map(spotCheckRow);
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
