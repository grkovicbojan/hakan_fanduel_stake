// Test metrics for a time window, each with the definition the client's
// requirements ask for. Nothing here is estimated: a metric with no data
// comes back as null and the UI shows it as "not measured".
import { all } from '../../common/db/portal.js';
import { bookmakerName, sportName } from './entities.js';
import { feedLabel } from './feeds.js';
import { analyseSpotCheck } from './spotcheck.js';
import { iso, stats, topCounts } from './util.js';

export const DEFINITIONS = {
  responseTime: 'Time from sending a request to receiving the full response, successful requests only. Not the age of the data.',
  successRate: 'Share of requests that returned HTTP 200 with valid JSON.',
  cycle: 'One search of a feed, plus follow-up requests (excluded_bets[]) when a page was full.',
  completeCycle: 'A cycle whose last page was not full, and where BetBurger\'s totalByFilter (surebets only) was reached. Only then is everything BetBurger had for the filter known to be received.',
  incompleteCycle: 'A cycle that ended with a full page, or below totalByFilter. Some opportunities may not have been delivered.',
  lifetime: 'Last seen minus first seen, for opportunities later confirmed gone by a complete cycle. A lower bound: the real lifetime is up to one poll interval longer at each end.',
  seenOnce: 'Opportunities seen in a single request only. Many of these mean shorter ones can disappear between two requests unseen.',
  ageAtFirstSight: 'Our first sight minus BetBurger\'s created_at for the opportunity: how old it was when this tool first received it. Depends on the poll interval and on clock accuracy.',
  freshnessAtFirstSight: 'Our first sight minus BetBurger\'s updated_at: how long since BetBurger last updated it.',
  gap: 'A period longer than max(3 × interval, 3 × median spacing, 60 s) with no successful request for a feed while it was enabled.',
  percentiles: 'Nearest-rank method.',
  spotCheckMissRate: 'Of the spot checks where the Betano/Stoiximan price was above Pinnacle\'s fair price (so BetBurger should show it), the share marked "not shown". Fair price by the proportional method; BetBurger\'s own method is not published.',
};

async function feedReport(db, feed, fromMs, toMs) {
  const polls = await all(db, `SELECT seq, sent_ms, ok, http_status, error, duration_ms, received, new_in_cycle, duplicates, invalid, full_page
    FROM polls WHERE feed_id = $1 AND sent_ms BETWEEN $2 AND $3 ORDER BY sent_ms`, [feed.id, fromMs, toMs]);
  if (!polls.length) return { id: feed.id, label: feedLabel(feed), enabled: feed.enabled, requests: { total: 0 } };

  const okPolls = polls.filter(p => p.ok);
  const errors = topCounts(polls.filter(p => !p.ok).map(p => (p.http_status ? `HTTP ${p.http_status}` : p.error?.split(':')[0] ?? 'error')), 10);
  const followUps = polls.filter(p => p.seq > 0);

  const cycles = await all(db, `SELECT complete, failed, total_by_filter, unique_items, requests
    FROM cycles WHERE feed_id = $1 AND started_ms BETWEEN $2 AND $3`, [feed.id, fromMs, toMs]);
  const done = cycles.filter(c => !c.failed);
  const incomplete = done.filter(c => !c.complete);
  const knownMissing = incomplete.filter(c => c.total_by_filter != null).map(c => Math.max(0, c.total_by_filter - c.unique_items));

  const opps = await all(db, `SELECT sport_id, market_label, target_bk, percent_first, percent_max, first_seen_ms, last_seen_ms, gone_ms,
    seen_polls, bb_created_ms, bb_updated_first_ms, check_mismatch, reappeared
    FROM opportunities WHERE feed_id = $1 AND first_seen_ms BETWEEN $2 AND $3`, [feed.id, fromMs, toMs]);
  const gone = opps.filter(o => o.gone_ms != null);
  const hours = Math.max((Math.min(toMs, polls[polls.length - 1].sent_ms) - polls[0].sent_ms) / 3_600_000, 1 / 60);

  // Gaps between successful requests.
  const okTimes = okPolls.filter(p => p.seq === 0).map(p => p.sent_ms);
  const spacing = okTimes.slice(1).map((t, i) => t - okTimes[i]);
  const threshold = Math.max(3 * feed.intervalSec * 1000, 3 * (stats(spacing).p50 ?? 0), 60_000);
  const gaps = [];
  for (let i = 1; i < okTimes.length; i++) {
    if (okTimes[i] - okTimes[i - 1] > threshold) gaps.push({ from: iso(okTimes[i - 1]), to: iso(okTimes[i]), seconds: Math.round((okTimes[i] - okTimes[i - 1]) / 1000) });
  }
  const covered = okTimes.length > 1 ? okTimes[okTimes.length - 1] - okTimes[0] : 0;
  const gapMs = gaps.reduce((s, g) => s + g.seconds * 1000, 0);

  return {
    id: feed.id,
    label: feedLabel(feed),
    enabled: feed.enabled,
    requests: {
      total: polls.length,
      ok: okPolls.length,
      failed: polls.length - okPolls.length,
      successRate: okPolls.length / polls.length,
      errors,
      first: iso(polls[0].sent_ms),
      last: iso(polls[polls.length - 1].sent_ms),
    },
    responseTimeMs: stats(okPolls.map(p => p.duration_ms)),
    cycles: {
      total: cycles.length,
      failed: cycles.length - done.length,
      complete: done.length - incomplete.length,
      incomplete: incomplete.length,
      completeRate: done.length ? (done.length - incomplete.length) / done.length : null,
      knownMissingPerIncompleteCycle: stats(knownMissing),
      followUpRequests: followUps.length,
      followUpNewItems: followUps.reduce((s, p) => s + (p.new_in_cycle ?? 0), 0),
      followUpRepeats: followUps.reduce((s, p) => s + Math.max(0, (p.received ?? 0) - (p.new_in_cycle ?? 0)), 0),
    },
    opportunities: {
      unique: opps.length,
      perHour: opps.length / hours,
      bySport: topCounts(opps.map(o => sportName(o.sport_id)), Infinity),
      byMarket: topCounts(opps.map(o => o.market_label), Infinity),
      byBookmaker: topCounts(opps.map(o => bookmakerName(o.target_bk)), Infinity),
      percentAtFirstSight: stats(opps.map(o => o.percent_first)),
      percentMax: stats(opps.map(o => o.percent_max)),
      reappeared: opps.filter(o => o.reappeared > 0).length,
    },
    timing: {
      confirmedGone: gone.length,
      lifetimeSec: stats(gone.map(o => (o.last_seen_ms - o.first_seen_ms) / 1000)),
      seenOnce: gone.filter(o => o.seen_polls === 1).length,
      seenOnceShare: gone.length ? gone.filter(o => o.seen_polls === 1).length / gone.length : null,
      ageAtFirstSightSec: stats(opps.filter(o => o.bb_created_ms).map(o => (o.first_seen_ms - o.bb_created_ms) / 1000)),
      freshnessAtFirstSightSec: stats(opps.filter(o => o.bb_updated_first_ms).map(o => (o.first_seen_ms - o.bb_updated_first_ms) / 1000)),
    },
    quality: {
      duplicatesInResponses: polls.reduce((s, p) => s + (p.duplicates ?? 0), 0),
      invalidRecords: polls.reduce((s, p) => s + (p.invalid ?? 0), 0),
      percentCheckMismatches: opps.filter(o => o.check_mismatch).length,
    },
    availability: {
      gapThresholdSec: Math.round(threshold / 1000),
      gaps, // all of them, so the count shown and the table always agree
      gapCount: gaps.length,
      coveredShare: covered ? 1 - gapMs / covered : null,
    },
  };
}

async function spotCheckReport(db, fromMs, toMs) {
  const rows = await all(db, 'SELECT * FROM spot_checks WHERE checked_ms BETWEEN $1 AND $2 ORDER BY checked_ms', [fromMs, toMs]);
  const shouldShow = rows.filter(r => r.expected === 'valuebet');
  const decided = shouldShow.filter(r => r.found !== 'unsure');
  const missed = decided.filter(r => r.found === 'no').length;
  return {
    total: rows.length,
    shouldShow: shouldShow.length,
    shown: decided.length - missed,
    notShown: missed,
    unsure: shouldShow.length - decided.length,
    missRate: decided.length ? missed / decided.length : null,
    aboveOnlyShownPrice: rows.filter(r => r.expected === 'above_pinnacle_only').length,
    shownWithoutValue: rows.filter(r => r.expected !== 'valuebet' && r.found === 'yes').length,
  };
}

// The report lists at most this many events (the newest); eventsTotal says how many there were.
const EVENT_LIMIT = 1000;

export async function buildReport({ db, feeds, fromMs, toMs, meta }) {
  const events = await all(db, `SELECT at_ms, level, message FROM events_log WHERE at_ms BETWEEN $1 AND $2 AND level != 'debug'
    ORDER BY at_ms DESC LIMIT ${EVENT_LIMIT}`, [fromMs, toMs]);
  const eventsTotal = events.length < EVENT_LIMIT ? events.length : Number((await all(db,
    `SELECT count(*) AS n FROM events_log WHERE at_ms BETWEEN $1 AND $2 AND level != 'debug'`, [fromMs, toMs]))[0].n);
  return {
    generatedAt: iso(Date.now()),
    window: { from: iso(fromMs), to: iso(toMs) },
    meta,
    feeds: await Promise.all(feeds.map(f => feedReport(db, f, fromMs, toMs))),
    spotChecks: await spotCheckReport(db, fromMs, toMs),
    events: events.map(e => ({ at: iso(e.at_ms), level: e.level, message: e.message })),
    eventsTotal,
    definitions: DEFINITIONS,
  };
}

export function spotCheckRow(r) {
  const other = r.pinnacle_other_odds;
  return { ...r, pinnacleOtherOdds: other, ...analyseSpotCheck({ pinnacleOdds: r.pinnacle_odds, pinnacleOtherOdds: other, softOdds: r.soft_odds }) };
}
