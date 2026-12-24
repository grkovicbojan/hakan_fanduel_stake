// Turns BetBurger API responses into one flat "opportunity" shape, following
// the public OpenAPI spec (rest-api-pr.betburger.com/v3/api-docs):
//   surebets:     { arbs: ArbsDto[], bets: BetDto[], total, total_by_filter, limit }
//   (the live API sends total_by_filter; the OpenAPI spec calls it totalByFilter)
//   valuebets V2: { valuebets: ValuebetV2Dto[], events: {id: BookmakerEventDto}, limit }
// Records that break the spec are counted, not guessed at.
import { PINNACLE_ID } from './entities.js';
import { num, toMs } from './util.js';

// Profit % of a plain 2-way surebet. BetBurger may quote either form, and
// Asian quarter lines or 3-leg formulas follow other maths, so a mismatch is
// a flag to look at, not proof of an error.
function surebetMismatch(legs, percent) {
  if (legs.length !== 2 || legs.some(l => !(l.odds > 1))) return false;
  const sum = legs.reduce((s, l) => s + 1 / l.odds, 0);
  const a = (1 / sum - 1) * 100;
  const b = (1 - sum) * 100;
  return Math.abs(a - percent) > 0.15 && Math.abs(b - percent) > 0.15;
}

export function normalizeArbs(body, mode) {
  const items = [];
  let duplicates = 0;
  let invalid = 0;
  const bets = new Map();
  for (const b of Array.isArray(body?.bets) ? body.bets : []) {
    if (b && b.id != null) bets.set(String(b.id), b);
  }
  const seen = new Set();
  const arbs = Array.isArray(body?.arbs) ? body.arbs : [];
  for (const a of arbs) {
    if (!a || a.id == null) { invalid++; continue; }
    const id = String(a.id);
    if (seen.has(id)) { duplicates++; continue; }
    const legIds = [a.bet1_id, a.bet2_id, a.bet3_id].filter(v => v != null && v !== '').map(String);
    const legBets = legIds.map(bid => bets.get(bid));
    const percent = num(a.percent);
    if (legIds.length < 2 || legBets.some(b => !b) || percent === null) { invalid++; continue; }
    const legs = legBets.map(b => ({
      betId: String(b.id),
      bookmakerId: num(b.bookmaker_id),
      odds: num(b.koef),
      marketType: num(b.market_and_bet_type),
      param: num(b.market_and_bet_type_param),
      period: num(b.period_identifier),
      updatedMs: toMs(b.updated_at),
      eventName: b.bookmaker_event_name ?? b.event_name ?? null,
      link: b.bookmaker_event_direct_link || b.direct_link || null,
    }));
    if (new Set(legIds).size !== legIds.length || legs.some(l => !(l.odds > 1) || !Number.isInteger(l.bookmakerId) || l.bookmakerId < 1)) {
      invalid++;
      continue;
    }
    seen.add(id);
    const reference = legs.find(l => l.bookmakerId === PINNACLE_ID) ?? legs[1];
    const target = legs.find(l => l !== reference) ?? legs[0];
    const nonPinnacle = legs.filter(l => l.bookmakerId !== PINNACLE_ID).map(l => l.betId);
    items.push({
      key: `${mode}:arb:${id}`,
      kind: 'arbs',
      mode,
      bbId: id,
      eventName: a.name || [a.home, a.away].filter(Boolean).join(' – ') || target.eventName,
      league: a.league ?? null,
      sportId: num(a.sport_id),
      eventStartMs: toMs(a.started_at),
      marketType: target.marketType,
      marketParam: target.param,
      period: target.period,
      targetBk: target.bookmakerId,
      targetOdds: target.odds,
      referenceBk: reference.bookmakerId,
      referenceOdds: reference.odds,
      referenceKind: 'surebet_leg',
      percent,
      bbCreatedMs: toMs(a.created_at),
      bbUpdatedMs: toMs(a.updated_at),
      directLink: target.link,
      checkMismatch: surebetMismatch(legs, percent),
      // Follow-up requests exclude these outcome IDs. Only the non-Pinnacle
      // legs, so other surebets sharing the same Pinnacle price stay visible.
      excludeIds: nonPinnacle.length ? nonPinnacle : legs.map(l => l.betId),
      snapshot: {
        legs,
        roi: num(a.roi),
        survivalProbability: num(a.survival_probability),
        middleValue: num(a.middle_value),
        paused: a.paused ?? null,
        isLive: a.is_live ?? null,
        arbType: a.arb_type ?? null,
        formulaId: num(a.arb_formula_id),
        eventId: num(a.event_id),
      },
    });
  }
  // Some accounts get total_by_filter = 0 even with results in the page: then it is unknown, not zero.
  let totalByFilter = num(body?.total_by_filter ?? body?.totalByFilter);
  if (totalByFilter === 0 && arbs.length > 0) totalByFilter = null;
  return { items, received: arbs.length, duplicates, invalid, totalByFilter, total: num(body?.total), limit: num(body?.limit) };
}

export function normalizeValuebetsV2(body, mode) {
  const items = [];
  let duplicates = 0;
  let invalid = 0;
  const events = new Map();
  if (body?.events && typeof body.events === 'object') {
    for (const [k, ev] of Object.entries(body.events)) {
      if (!ev) continue;
      events.set(String(k), ev);
      if (ev.bookmaker_event_id != null) events.set(String(ev.bookmaker_event_id), ev);
    }
  }
  const seen = new Set();
  const list = Array.isArray(body?.valuebets) ? body.valuebets : [];
  for (const v of list) {
    const id = v?.valuebet_id != null ? String(v.valuebet_id) : null;
    const odds = num(v?.odds);
    const fair = num(v?.reference_bk_margin_stripped_koef);
    const percent = num(v?.percent);
    if (!id || !(odds > 1) || percent === null || !Number.isInteger(num(v.bookmaker_id)) ||
        num(v.bookmaker_id) < 1 || !Number.isInteger(num(v.market_and_bet_type)) || num(v.market_and_bet_type)<1) { invalid++; continue; }
    if (seen.has(id)) { duplicates++; continue; }
    seen.add(id);
    const ev = events.get(String(v.bookmaker_event_id)) ?? null;
    // Spec: PA = 1/OddsTrue - 1/OddsBookmaker. Accept % or fraction.
    let mismatch = false;
    if (fair > 1 && odds > 1) {
      const pa = 1 / fair - 1 / odds;
      mismatch = (Math.abs(pa * 100 - percent) > 0.15 && Math.abs(pa - percent) > 0.0015) || odds <= fair;
    }
    items.push({
      key: `${mode}:vb2:${id}`,
      kind: 'valuebets_v2',
      mode,
      bbId: id,
      eventName: ev?.canonical_event_name || ev?.event_name || ev?.bookmaker_event_name || null,
      league: ev?.canonical_league_name || ev?.league_name || ev?.league || null,
      sportId: num(ev?.sport_id),
      eventStartMs: toMs(v.started_at ?? ev?.started_at),
      marketType: num(v.market_and_bet_type),
      marketParam: num(v.market_and_bet_type_param),
      period: num(v.period_identifier),
      targetBk: num(v.bookmaker_id),
      targetOdds: odds,
      referenceBk: num(v.reference_bookmaker_id),
      referenceOdds: fair,
      referenceKind: 'fair_no_vig',
      percent,
      bbCreatedMs: toMs(v.created_at),
      bbUpdatedMs: toMs(v.updated_at),
      directLink: ev?.bookmaker_event_direct_link || v.direct_link || null,
      checkMismatch: mismatch,
      excludeIds: v.target_bookmaker_bet_id != null ? [String(v.target_bookmaker_bet_id)] : [],
      snapshot: {
        targetBetId: v.target_bookmaker_bet_id ?? null,
        referenceBetId: v.reference_bookmaker_bet_id ?? null,
        eventId: num(v.event_id),
        bookmakerEventId: num(v.bookmaker_event_id),
        paused: v.paused ?? null,
        diff: v.diff ?? null,
        marketDepth: num(v.market_depth),
        referenceMarketDepth: num(v.reference_market_depth),
        oddsLay: num(v.odds_lay),
        lay: v.lay ?? null,
        players: [v.player1Name, v.player2Name].filter(Boolean),
        score: body?.eventsCurrentScore?.[v.event_id] ?? null,
      },
    });
  }
  return { items, received: list.length, duplicates, invalid, totalByFilter: null, total: null, limit: num(body?.limit) };
}

export function normalize(kind, body, mode) {
  return kind === 'arbs' ? normalizeArbs(body, mode) : normalizeValuebetsV2(body, mode);
}
