import { all, one, placeholders, tx } from '../../common/db/portal.js';
import { marketLabel } from './entities.js';

const v = x => (x === undefined ? null : x);
const json = x => JSON.stringify(x ?? null);

const SQL = {
  getSetting: 'SELECT value FROM settings WHERE key = $1',
  setSetting: 'INSERT INTO settings(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  insertCycle: 'INSERT INTO cycles(feed_id, started_ms) VALUES ($1, $2) RETURNING id',
  finishCycle: 'UPDATE cycles SET finished_ms = $1, requests = $2, unique_items = $3, total_by_filter = $4, complete = $5, failed = $6 WHERE id = $7',
  insertPoll: `INSERT INTO polls(cycle_id, feed_id, seq, sent_ms, received_ms, duration_ms, http_status, ok, error,
    received, new_in_cycle, duplicates, invalid, total_by_filter, total, full_page, bytes, http_date)
    VALUES (${placeholders(18)}) RETURNING id`,
  insertRaw: 'INSERT INTO raw_responses(poll_id, body_gz) VALUES ($1, $2)',
  getOpp: 'SELECT percent_last, target_odds, reference_odds, gone_ms FROM opportunities WHERE key = $1',
  insertOpp: `INSERT INTO opportunities(key, feed_id, kind, mode, bb_id, event_name, league, sport_id, event_start_ms,
    market_type, market_param, period, market_label, target_bk, target_odds, reference_bk, reference_odds, reference_kind,
    percent_first, percent_last, percent_max, bb_created_ms, bb_updated_ms, bb_updated_first_ms, direct_link, snapshot,
    first_seen_ms, last_seen_ms, first_poll_id, last_cycle_id, check_mismatch)
    VALUES (${placeholders(31)})`,
  updateOpp: `UPDATE opportunities SET last_seen_ms = $1, seen_polls = seen_polls + 1, last_cycle_id = $2,
    percent_last = $3, percent_max = GREATEST(percent_max, $3), target_odds = $4, reference_odds = $5,
    bb_updated_ms = $6, snapshot = $7, gone_ms = NULL, reappeared = reappeared + $8,
    check_mismatch = check_mismatch OR $9 WHERE key = $10`,
  insertChange: 'INSERT INTO opportunity_changes(key, at_ms, percent, target_odds, reference_odds) VALUES ($1, $2, $3, $4, $5)',
  markGone: `UPDATE opportunities SET gone_ms = $1 WHERE feed_id = $2 AND gone_ms IS NULL
    AND (last_cycle_id IS NULL OR last_cycle_id < $3)`,
  logEvent: 'INSERT INTO events_log(at_ms, level, message) VALUES ($1, $2, $3)',
  recentRequests: 'SELECT sent_ms FROM polls WHERE sent_ms > $1 ORDER BY sent_ms',
  recentResults: 'SELECT received_ms AS at, received AS n FROM polls WHERE received_ms > $1 AND received > 0 ORDER BY received_ms',
  pruneRaw: 'DELETE FROM raw_responses WHERE poll_id IN (SELECT id FROM polls WHERE sent_ms < $1)',
};

export class Store {
  constructor(db) {
    this.db = db;
  }

  async getSetting(key, fallback) {
    const row = await one(this.db, SQL.getSetting, [key]);
    return row ? row.value : fallback;
  }

  async setSetting(key, value) {
    await this.db.query(SQL.setSetting, [key, json(value)]);
  }

  // Logging must never break the caller (or crash the process when the database is down).
  async log(level, message, atMs = Date.now()) {
    try {
      await this.db.query(SQL.logEvent, [atMs, level, message]);
    } catch (e) {
      console.error(`[${level}] ${message} (not saved: ${e.message})`);
    }
  }

  async startCycle(feedId, startedMs) {
    return (await one(this.db, SQL.insertCycle, [feedId, startedMs])).id;
  }

  async finishCycle(cycleId, c) {
    await this.db.query(SQL.finishCycle, [c.finishedMs, c.requests, c.uniqueItems, v(c.totalByFilter), Boolean(c.complete), Boolean(c.failed), cycleId]);
  }

  // One request: its log row, its raw body and the opportunities it carried, in one transaction.
  recordPoll(poll, rawGz, items, { feedId, cycleId }) {
    return tx(this.db, async client => {
      const { id: pollId } = await one(client, SQL.insertPoll, [
        cycleId, feedId, poll.seq, poll.sentMs, v(poll.receivedMs), v(poll.durationMs), v(poll.httpStatus), Boolean(poll.ok),
        v(poll.error), v(poll.received), v(poll.newInCycle), v(poll.duplicates), v(poll.invalid), v(poll.totalByFilter),
        v(poll.total), v(poll.fullPage), v(poll.bytes), v(poll.httpDate)]);
      if (rawGz) await client.query(SQL.insertRaw, [pollId, rawGz]);
      for (const it of items) await this.#upsert(client, it, { feedId, cycleId, pollId, atMs: poll.receivedMs });
      return pollId;
    });
  }

  async #upsert(client, it, { feedId, cycleId, pollId, atMs }) {
    const existing = await one(client, SQL.getOpp, [it.key]);
    const snapshot = json(it.snapshot);
    const change = [it.key, atMs, it.percent, v(it.targetOdds), v(it.referenceOdds)];
    if (!existing) {
      await client.query(SQL.insertOpp, [
        it.key, feedId, it.kind, it.mode, it.bbId, v(it.eventName), v(it.league), v(it.sportId), v(it.eventStartMs),
        v(it.marketType), v(it.marketParam), v(it.period), marketLabel(it.marketType, it.marketParam, it.sportId, it.period),
        v(it.targetBk), v(it.targetOdds), v(it.referenceBk), v(it.referenceOdds), it.referenceKind,
        it.percent, it.percent, it.percent, v(it.bbCreatedMs), v(it.bbUpdatedMs), v(it.bbUpdatedMs), v(it.directLink), snapshot,
        atMs, atMs, pollId, cycleId, Boolean(it.checkMismatch)]);
      await client.query(SQL.insertChange, change);
      return;
    }
    await client.query(SQL.updateOpp, [
      atMs, cycleId, it.percent, v(it.targetOdds), v(it.referenceOdds), v(it.bbUpdatedMs), snapshot,
      existing.gone_ms != null ? 1 : 0, Boolean(it.checkMismatch), it.key]);
    if (existing.percent_last !== it.percent || existing.target_odds !== v(it.targetOdds)
      || existing.reference_odds !== v(it.referenceOdds)) {
      await client.query(SQL.insertChange, change);
    }
  }

  // Only called after a complete cycle: anything of this feed not seen in it has gone.
  async markGone(feedId, cycleId, goneMs) {
    return (await this.db.query(SQL.markGone, [goneMs, feedId, cycleId])).rowCount;
  }

  async recentRequestTimes(sinceMs) {
    return (await all(this.db, SQL.recentRequests, [sinceMs])).map(r => r.sent_ms);
  }

  async recentResults(sinceMs) {
    return all(this.db, SQL.recentResults, [sinceMs]);
  }

  async pruneRaw(beforeMs) {
    return (await this.db.query(SQL.pruneRaw, [beforeMs])).rowCount;
  }
}
