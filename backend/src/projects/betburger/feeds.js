// A "feed" is one BetBurger search that the poller repeats: a kind (surebets
// or V2 valuebets), prematch or live, and the BetBurger filter IDs to use.
export const KINDS = {
  arbs: {
    label: 'Surebets',
    path: '/api/v1/arbs/bot_pro_search',
    sorts: ['percent', 'roi', 'value_bet_index', 'valuebet_percent', 'middle_value', 'middles', 'age', 'arb_age',
      'middle_age', 'started_at', 'beginningTime', 'event_time', 'arb_created_at', 'arb_created_at_asc'],
  },
  valuebets_v2: {
    label: 'Valuebets V2',
    path: '/api/v2/valuebets/bot_pro_search',
    sorts: ['percent', 'valuebet_percent', 'updated_at', 'created_at', 'created_at_asc', 'started_at', 'value_bet_index'],
  },
};

export const MODES = ['prematch', 'live'];

// The API page says "up to 30 results per request".
export const MAX_PER_PAGE = 30;

const base = { enabled: false, filterIds: [], bookmakers: [], eventArbTypes: [], perPage: MAX_PER_PAGE, followUps: 3, sortBy: 'percent' };

export const DEFAULT_FEEDS = [
  { ...base, id: 'prematch_valuebets', kind: 'valuebets_v2', mode: 'prematch', intervalSec: 20 },
  { ...base, id: 'live_valuebets', kind: 'valuebets_v2', mode: 'live', intervalSec: 5 },
  { ...base, id: 'prematch_surebets', kind: 'arbs', mode: 'prematch', intervalSec: 30 },
  { ...base, id: 'live_surebets', kind: 'arbs', mode: 'live', intervalSec: 5 },
];

export function feedLabel(feed) {
  return `${feed.mode === 'live' ? 'Live' : 'Prematch'} ${KINDS[feed.kind]?.label ?? feed.kind}`;
}

// Saved feeds keep their settings; feeds added to the defaults later appear too.
export function mergeFeeds(saved) {
  const byId = new Map((Array.isArray(saved) ? saved : []).map(f => [f.id, f]));
  return DEFAULT_FEEDS.map(d => ({ ...d, ...(byId.get(d.id) ?? {}), id: d.id, kind: d.kind, mode: d.mode }));
}

function intList(v, name, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[\s,]+/).filter(Boolean);
  return list.map(x => {
    const n = Number(x);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name}: "${x}" is not a valid number`);
    return n;
  });
}

function intIn(v, name, min, max) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

export function validateFeeds(input) {
  if (!Array.isArray(input)) throw new Error('feeds must be a list');
  const byId = new Map(input.map(f => [f?.id, f]));
  return DEFAULT_FEEDS.map(d => {
    const f = byId.get(d.id);
    if (!f) return d;
    const label = feedLabel(d);
    const feed = {
      ...d,
      enabled: Boolean(f.enabled),
      filterIds: intList(f.filterIds, `${label} filter IDs`),
      bookmakers: intList(f.bookmakers, `${label} bookmakers`),
      eventArbTypes: intList(f.eventArbTypes, `${label} market types`, { min: 1, max: 10 }),
      perPage: intIn(f.perPage, `${label} results per request`, 1, MAX_PER_PAGE),
      followUps: intIn(f.followUps, `${label} follow-up requests`, 0, 10),
      intervalSec: intIn(f.intervalSec, `${label} interval (seconds)`, 1, 3600),
      sortBy: KINDS[d.kind].sorts.includes(f.sortBy) ? f.sortBy : 'percent',
    };
    if (feed.enabled && feed.filterIds.length === 0) {
      throw new Error(`${label}: add at least one BetBurger filter ID before enabling it`);
    }
    return feed;
  });
}

export function validateBudget(input) {
  return {
    maxRequestsPerHour: intIn(input?.maxRequestsPerHour, 'Max requests per hour', 1, 100000),
    maxResultsPerMinute: intIn(input?.maxResultsPerMinute, 'Max results per minute', 1, 1000000),
    rawRetentionDays: intIn(input?.rawRetentionDays ?? 0, 'Raw response retention (days)', 0, 3650),
  };
}
