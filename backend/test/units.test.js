import assert from 'node:assert/strict';
import test from 'node:test';
import { Budget } from '../src/projects/betburger/budget.js';
import { marketLabel } from '../src/projects/betburger/entities.js';
import { validateFeeds, DEFAULT_FEEDS } from '../src/projects/betburger/feeds.js';
import { normalizeArbs, normalizeValuebetsV2 } from '../src/projects/betburger/normalize.js';
import { analyseSpotCheck, validateSpotCheck } from '../src/projects/betburger/spotcheck.js';
import { stats, toMs } from '../src/projects/betburger/util.js';

test('toMs reads seconds, milliseconds, numeric strings and ISO dates', () => {
  assert.equal(toMs(1_764_000_000), 1_764_000_000_000);
  assert.equal(toMs(1_764_000_000_123), 1_764_000_000_123);
  assert.equal(toMs('1764000000'), 1_764_000_000_000);
  assert.equal(toMs('2025-11-24T16:00:00Z'), Date.parse('2025-11-24T16:00:00Z'));
  assert.equal(toMs(null), null);
  assert.equal(toMs('garbage'), null);
});

test('stats uses nearest-rank percentiles', () => {
  const s = stats([5, 1, 4, 2, 3, 6, 7, 8, 9, 10]);
  assert.equal(s.p50, 5);
  assert.equal(s.p95, 10);
  assert.equal(s.max, 10);
  assert.equal(stats([]).count, 0);
});

test('market labels fill in the line and period', () => {
  assert.equal(marketLabel(19, 2.5, 7, 0), 'Total Over(2.5)');
  assert.equal(marketLabel(17, -1, 7, 1), 'Asian Handicap1(-1.0) · 1 half');
});

const arbBody = {
  total_by_filter: 2,
  total: 900,
  arbs: [
    { id: 'a1', percent: 3.73, bet1_id: 'b-soft', bet2_id: 'b-pin', sport_id: 7, name: 'Real - Barca', league: 'LaLiga', created_at: '1764000000', updated_at: 1764000005 },
    { id: 'a1', percent: 3.73, bet1_id: 'b-soft', bet2_id: 'b-pin' },
    { id: 'a2', percent: 1.0, bet1_id: 'missing', bet2_id: 'b-pin' },
  ],
  bets: [
    { id: 'b-soft', bookmaker_id: 76, koef: 2.05, market_and_bet_type: 19, market_and_bet_type_param: 2.5, period_identifier: 0, updated_at: '1764000004' },
    { id: 'b-pin', bookmaker_id: 1, koef: 2.10, market_and_bet_type: 20, market_and_bet_type_param: 2.5, period_identifier: 0 },
  ],
};

test('surebets: legs joined, Pinnacle as reference, duplicates and broken records counted', () => {
  const n = normalizeArbs(arbBody, 'prematch');
  assert.equal(n.received, 3);
  assert.equal(n.items.length, 1);
  assert.equal(n.duplicates, 1);
  assert.equal(n.invalid, 1);
  assert.equal(n.totalByFilter, 2);
  assert.equal(normalizeArbs({ ...arbBody, total_by_filter: 0 }, 'prematch').totalByFilter, null, 'zero with results means unknown');
  const it = n.items[0];
  assert.equal(it.key, 'prematch:arb:a1');
  assert.equal(it.targetBk, 76);
  assert.equal(it.targetOdds, 2.05);
  assert.equal(it.referenceBk, 1);
  assert.equal(it.bbCreatedMs, 1_764_000_000_000);
  assert.deepEqual(it.excludeIds, ['b-soft']);
  assert.equal(it.checkMismatch, false); // 1/2.05 + 1/2.10 -> 3.73 %
});

test('surebets: a percent that does not fit the odds is flagged', () => {
  const body = structuredClone(arbBody);
  body.arbs[0].percent = 9;
  assert.equal(normalizeArbs(body, 'live').items[0].checkMismatch, true);
});

test('valuebets V2: event joined, fair odds kept, PA checked', () => {
  const body = {
    limit: 30,
    valuebets: [
      { valuebet_id: 'v1', target_bookmaker_bet_id: 't1', bookmaker_event_id: 55, bookmaker_id: 798, reference_bookmaker_id: 1,
        market_and_bet_type: 1, period_identifier: 0, reference_bk_margin_stripped_koef: 2.0, odds: 2.2, percent: 4.55, created_at: 1764000000000 },
      { valuebet_id: 'v2', bookmaker_id: 76, odds: 1.9, percent: 2 },
    ],
    events: { 55: { bookmaker_event_id: 55, canonical_event_name: 'Real - Barca', canonical_league_name: 'LaLiga', sport_id: 7 } },
  };
  const n = normalizeValuebetsV2(body, 'live');
  assert.equal(n.items.length, 1);
  assert.equal(n.invalid, 1);
  const v = n.items[0];
  assert.equal(v.eventName, 'Real - Barca');
  assert.equal(v.referenceOdds, 2.0);
  assert.equal(v.checkMismatch, false); // (1/2.0 - 1/2.2) * 100 = 4.55
  assert.deepEqual(v.excludeIds, ['t1']);
});

test('budget spaces requests evenly and caps the hour and the minute', () => {
  const b = new Budget({ maxRequestsPerHour: 3600, maxResultsPerMinute: 60 });
  assert.equal(b.minGapMs(), 1000);
  assert.equal(b.canSend(0, 30), true);
  b.recordRequest(0);
  assert.equal(b.waitMs(500, 30), 500);
  b.recordResults(0, 30);
  b.recordRequest(1000);
  b.recordResults(1000, 30);
  assert.equal(b.canSend(2000, 30), false); // 60 results already this minute
  assert.equal(b.waitMs(2000, 30), 58_000);
  const h = new Budget({ maxRequestsPerHour: 2, maxResultsPerMinute: 1e6 });
  h.recordRequest(0);
  h.recordRequest(1_800_000);
  assert.equal(h.waitMs(1_900_000, 1), 1_700_000);
});

test('feed validation refuses an enabled feed without a filter ID', () => {
  const feeds = structuredClone(DEFAULT_FEEDS);
  feeds[0].enabled = true;
  assert.throws(() => validateFeeds(feeds), /filter ID/);
  feeds[0].filterIds = '123, 456';
  assert.deepEqual(validateFeeds(feeds)[0].filterIds, [123, 456]);
  feeds[0].perPage = 50;
  assert.throws(() => validateFeeds(feeds), /results per request/);
});

test('spot check: fair price by the proportional method', () => {
  const a = analyseSpotCheck({ pinnacleOdds: 1.95, pinnacleOtherOdds: [1.95], softOdds: 2.05 });
  assert.ok(Math.abs(a.fairOdds - 2.0) < 1e-9);
  assert.equal(a.expected, 'valuebet');
  assert.equal(analyseSpotCheck({ pinnacleOdds: 1.95, pinnacleOtherOdds: [1.95], softOdds: 1.98 }).expected, 'above_pinnacle_only');
  assert.equal(analyseSpotCheck({ pinnacleOdds: 1.95, pinnacleOtherOdds: [1.95], softOdds: 1.9 }).expected, 'none');
  assert.throws(() => validateSpotCheck({ pinnacleOdds: 1.95, pinnacleOtherOdds: '', softOdds: 2, found: 'yes' }, Date.now()), /other side/);
});
