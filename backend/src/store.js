import { tx } from './db.js';
import { marketLabel } from './entities.js';

// node:sqlite rejects undefined and booleans.
const v = x => (x === undefined ? null : typeof x === 'boolean' ? (x ? 1 : 0) : x);
const id = r => Number(r.lastInsertRowid);

export class Store {
  constructor(db) {
    this.db = db;
    const p = sql => db.prepare(sql);
    this.q = {
      getSetting: p('SELECT value FROM settings WHERE key = ?'),
      setSetting: p('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
      insertCycle: p('INSERT INTO cycles(feed_id, started_ms) VALUES (?, ?)'),
      finishCycle: p('UPDATE cycles SET finished_ms = ?, requests = ?, unique_items = ?, total_by_filter = ?, complete = ?, failed = ? WHERE id = ?'),
      insertPoll: p(`INSERT INTO polls(cycle_id, feed_id, seq, sent_ms, received_ms, duration_ms, http_status, ok, error,
        received, new_in_cycle, duplicates, invalid, total_by_filter, total, full_page, bytes, http_date)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      insertRaw: p('INSERT INTO raw_responses(poll_id, body_gz) VALUES (?, ?)'),
      getOpp: p('SELECT percent_last, target_odds, reference_odds, gone_ms FROM opportunities WHERE key = ?'),
      insertOpp: p(`INSERT INTO opportunities(key, feed_id, kind, mode, bb_id, event_name, league, sport_id, event_start_ms,
        market_type, market_param, period, market_label, target_bk, target_odds, reference_bk, reference_odds, reference_kind,
        percent_first, percent_last, percent_max, bb_created_ms, bb_updated_ms, bb_updated_first_ms, direct_link, snapshot,
        first_seen_ms, last_seen_ms, first_poll_id, last_cycle_id, check_mismatch)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      updateOpp: p(`UPDATE opportunities SET last_seen_ms = ?, seen_polls = seen_polls + 1, last_cycle_id = ?,
        percent_last = ?, percent_max = MAX(COALESCE(percent_max, ?), ?), target_odds = ?, reference_odds = ?,
        bb_updated_ms = ?, snapshot = ?, gone_ms = NULL, reappeared = reappeared + ?,
        check_mismatch = MAX(check_mismatch, ?) WHERE key = ?`),
      insertChange: p('INSERT INTO opportunity_changes(key, at_ms, percent, target_odds, reference_odds) VALUES (?, ?, ?, ?, ?)'),
      markGone: p(`UPDATE opportunities SET gone_ms = ? WHERE feed_id = ? AND gone_ms IS NULL
        AND (last_cycle_id IS NULL OR last_cycle_id < ?)`),
      logEvent: p('INSERT INTO events_log(at_ms, level, message) VALUES (?, ?, ?)'),
      recentRequests: p('SELECT sent_ms FROM polls WHERE sent_ms > ? ORDER BY sent_ms'),
      recentResults: p('SELECT received_ms AS at, received AS n FROM polls WHERE received_ms > ? AND received > 0 ORDER BY received_ms'),
      pruneRaw: p('DELETE FROM raw_responses WHERE poll_id IN (SELECT id FROM polls WHERE sent_ms < ?)'),
    };
  }

  getSetting(key, fallback) {
    const row = this.q.getSetting.get(key);
    if (!row) return fallback;
    try { return JSON.parse(row.value); } catch { return fallback; }
  }

  setSetting(key, value) {
    this.q.setSetting.run(key, JSON.stringify(value));
  }

  log(level, message, atMs = Date.now()) {
    this.q.logEvent.run(atMs, level, message);
  }

  startCycle(feedId, startedMs) {
    return id(this.q.insertCycle.run(feedId, startedMs));
  }

  finishCycle(cycleId, c) {
    this.q.finishCycle.run(c.finishedMs, c.requests, c.uniqueItems, v(c.totalByFilter), v(c.complete), v(c.failed), cycleId);
  }

  // One request: its log row, its raw body and the opportunities it carried, in one transaction.
  recordPoll(poll, rawGz, items, { feedId, cycleId }) {
    return tx(this.db, () => {
      const pollId = id(this.q.insertPoll.run(
        cycleId, feedId, poll.seq, poll.sentMs, v(poll.receivedMs), v(poll.durationMs), v(poll.httpStatus), v(poll.ok),
        v(poll.error), v(poll.received), v(poll.newInCycle), v(poll.duplicates), v(poll.invalid), v(poll.totalByFilter),
        v(poll.total), v(poll.fullPage), v(poll.bytes), v(poll.httpDate)));
      if (rawGz) this.q.insertRaw.run(pollId, rawGz);
      for (const it of items) this.#upsert(it, { feedId, cycleId, pollId, atMs: poll.receivedMs });
      return pollId;
    });
  }

  #upsert(it, { feedId, cycleId, pollId, atMs }) {
    const existing = this.q.getOpp.get(it.key);
    const snapshot = JSON.stringify(it.snapshot ?? null);
    if (!existing) {
      this.q.insertOpp.run(
        it.key, feedId, it.kind, it.mode, it.bbId, v(it.eventName), v(it.league), v(it.sportId), v(it.eventStartMs),
        v(it.marketType), v(it.marketParam), v(it.period), marketLabel(it.marketType, it.marketParam, it.sportId, it.period),
        v(it.targetBk), v(it.targetOdds), v(it.referenceBk), v(it.referenceOdds), it.referenceKind,
        it.percent, it.percent, it.percent, v(it.bbCreatedMs), v(it.bbUpdatedMs), v(it.bbUpdatedMs), v(it.directLink), snapshot,
        atMs, atMs, pollId, cycleId, v(it.checkMismatch));
      this.q.insertChange.run(it.key, atMs, it.percent, v(it.targetOdds), v(it.referenceOdds));
      return;
    }
    this.q.updateOpp.run(
      atMs, cycleId, it.percent, it.percent, it.percent, v(it.targetOdds), v(it.referenceOdds), v(it.bbUpdatedMs), snapshot,
      existing.gone_ms != null ? 1 : 0, v(it.checkMismatch), it.key);
    if (existing.percent_last !== it.percent || existing.target_odds !== v(it.targetOdds)
      || existing.reference_odds !== v(it.referenceOdds)) {
      this.q.insertChange.run(it.key, atMs, it.percent, v(it.targetOdds), v(it.referenceOdds));
    }
  }

  // Only called after a complete cycle: anything of this feed not seen in it has gone.
  markGone(feedId, cycleId, goneMs) {
    return Number(this.q.markGone.run(goneMs, feedId, cycleId).changes);
  }

  recentRequestTimes(sinceMs) {
    return this.q.recentRequests.all(sinceMs).map(r => r.sent_ms);
  }

  recentResults(sinceMs) {
    return this.q.recentResults.all(sinceMs);
  }

  pruneRaw(beforeMs) {
    return Number(this.q.pruneRaw.run(beforeMs).changes);
  }
}
