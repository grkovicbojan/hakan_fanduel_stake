// A fake BetBurger API for trying the tool before there is a real token.
// Responses follow the public OpenAPI spec's shapes. Every team and league
// name says "Mock", and the UI shows a banner, so this data can't be taken
// for real data. It goes to its own database file.
//
// Behaviour worth testing against: counts that rise above one page (30), so
// follow-ups and incomplete cycles happen; opportunities that live from a
// few seconds to many minutes; mixed timestamp formats; and occasional
// errors. Token "invalid" gives 401, "unpaid" gives 402.
import crypto from 'node:crypto';
import express from 'express';

const BOOKS = { pinnacle: 1, targets: [76, 729, 798] };
const SPORTS = [7, 2, 8, 6]; // Soccer, Basketball, Tennis, Hockey
const MARKETS = [[19, 20], [17, 18], [1, 2]]; // totals, Asian handicap, winner

const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const hex = () => crypto.randomBytes(8).toString('hex');
const round2 = x => Math.round(x * 100) / 100;

class World {
  constructor(mode) {
    this.mode = mode;
    this.arbs = new Map();
    this.valuebets = new Map();
    this.events = Array.from({ length: 40 }, (_, i) => ({
      id: 9_000_000 + i + (mode === 'live' ? 1000 : 0),
      bkEventId: 7_000_000 + i + (mode === 'live' ? 1000 : 0),
      sportId: pick(SPORTS),
      home: `Mock Team ${2 * i + 1}`,
      away: `Mock Team ${2 * i + 2}`,
      league: `Mock League ${(i % 5) + 1}`,
      startMs: Date.now() + (mode === 'live' ? -rand(5, 80) * 60_000 : rand(1, 72) * 3_600_000),
    }));
  }

  lifetimeMs() {
    return this.mode === 'live' ? rand(4, 150) * 1000 : rand(20, 1200) * 1000;
  }

  // How many should exist right now: a slow wave that crosses one page (30).
  target(base, amp, t) {
    return Math.max(0, Math.round(base + amp * Math.sin(t / 90_000) + rand(-3, 3)));
  }

  advance(t) {
    for (const m of [this.arbs, this.valuebets]) for (const [k, x] of m) if (x.endMs <= t) m.delete(k);
    while (this.arbs.size < this.target(28, 18, t)) this.addArb(t);
    while (this.valuebets.size < this.target(32, 22, t)) this.addValuebet(t);
    for (const m of [this.arbs, this.valuebets]) {
      for (const x of m.values()) {
        if (Math.random() < 0.05) { x.updatedMs = t; x.drift = round2((x.drift ?? 0) + rand(-0.02, 0.02)); }
      }
    }
  }

  addArb(t) {
    const ev = pick(this.events);
    const [m1, m2] = pick(MARKETS);
    const param = m1 === 1 ? null : pick([-1.5, -0.5, 0.5, 1.5, 2.5, 3.5]);
    const edge = rand(0.003, 0.05);
    const p = rand(0.35, 0.65);
    const pinnOdds = round2(1 / (p * (1 + edge / 2)));
    const softOdds = round2(1 / ((1 - p) * (1 - edge)));
    this.arbs.set(hex(), {
      ev, param, m1, m2, pinnOdds, softOdds, softBook: pick(BOOKS.targets), betA: hex(), betB: hex(),
      createdMs: t, updatedMs: t, endMs: t + this.lifetimeMs(),
    });
  }

  addValuebet(t) {
    const ev = pick(this.events);
    const [m] = pick(MARKETS);
    const fair = round2(rand(1.4, 4.2));
    const odds = round2(fair * (1 + rand(0.005, 0.09)));
    this.valuebets.set(hex(), {
      ev, m, param: m === 1 ? null : pick([-1.5, -0.5, 0.5, 2.5, 3.5]), fair, odds, softBook: pick(BOOKS.targets),
      betT: hex(), betR: hex(), createdMs: t, updatedMs: t, endMs: t + this.lifetimeMs(),
    });
  }

  arbResponse(perPage, excluded) {
    const all = [...this.arbs.entries()].map(([id, a]) => {
      const soft = round2(a.softOdds * (1 + (a.drift ?? 0)));
      const sum = 1 / a.pinnOdds + 1 / soft;
      return { id, a, soft, percent: round2((1 / sum - 1) * 100) };
    }).filter(x => x.percent > 0).sort((x, y) => y.percent - x.percent);
    const visible = all.filter(x => !excluded.has(x.a.betB) && !excluded.has(x.a.betA));
    const page = visible.slice(0, perPage);
    const bets = [];
    const arbs = page.map(({ id, a, soft, percent }) => {
      const sec = ms => Math.floor(ms / 1000);
      const bet = (betId, bk, koef, market) => ({
        id: betId, bookmaker_id: bk, koef, market_and_bet_type: market, market_and_bet_type_param: a.param,
        period_identifier: 0, event_id: a.ev.id, bookmaker_event_id: a.ev.bkEventId, sport_id: a.ev.sportId,
        home: a.ev.home, away: a.ev.away, league: a.ev.league, started_at: sec(a.ev.startMs),
        updated_at: String(sec(a.updatedMs)), bookmaker_event_name: `${a.ev.home} - ${a.ev.away}`,
        bookmaker_event_direct_link: null, direct_link: null,
      });
      bets.push(bet(a.betA, BOOKS.pinnacle, a.pinnOdds, a.m2), bet(a.betB, a.softBook, soft, a.m1));
      return {
        id, event_id: a.ev.id, percent, bet1_id: a.betB, bet2_id: a.betA, arb_type: `${a.ev.sportId}:1`,
        min_koef: Math.min(soft, a.pinnOdds), max_koef: Math.max(soft, a.pinnOdds), roi: Math.round(percent * 10),
        bk_ids: [a.softBook, BOOKS.pinnacle], created_at: sec(a.createdMs), updated_at: sec(a.updatedMs),
        started_at: sec(a.ev.startMs), league: a.ev.league, sport_id: a.ev.sportId, is_live: this.mode === 'live',
        home: a.ev.home, away: a.ev.away, name: `${a.ev.home} - ${a.ev.away}`, paused: false,
        survival_probability: round2(rand(0.3, 0.95)),
      };
    });
    return { limit: perPage, total: all.length + 500, total_by_filter: visible.length, arbs, bets, max_percent: all[0]?.percent ?? 0 };
  }

  valuebetResponse(perPage, excluded) {
    const list = [...this.valuebets.entries()]
      .filter(([, v]) => !excluded.has(v.betT))
      .map(([id, v]) => {
        const odds = round2(v.odds * (1 + (v.drift ?? 0)));
        return { id, v, odds, percent: round2((1 / v.fair - 1 / odds) * 100) };
      })
      .filter(x => x.percent > 0)
      .sort((x, y) => y.percent - x.percent)
      .slice(0, perPage);
    const events = {};
    const valuebets = list.map(({ id, v, odds, percent }) => {
      events[v.ev.bkEventId] = {
        bookmaker_event_id: v.ev.bkEventId, bookmaker_id: v.softBook, canonical_event_name: `${v.ev.home} - ${v.ev.away}`,
        event_name: `${v.ev.home} - ${v.ev.away}`, canonical_league_name: v.ev.league, league: v.ev.league,
        sport_id: v.ev.sportId, started_at: v.ev.startMs, bookmaker_event_direct_link: null,
      };
      return {
        valuebet_id: id, target_bookmaker_bet_id: v.betT, reference_bookmaker_bet_id: v.betR, bookmaker_event_id: v.ev.bkEventId,
        event_id: v.ev.id, paused: false, bookmaker_id: v.softBook, reference_bookmaker_id: BOOKS.pinnacle,
        market_and_bet_type: v.m, market_and_bet_type_param: v.param, period_identifier: 0,
        reference_bk_margin_stripped_koef: v.fair, percent, odds, created_at: v.createdMs, started_at: v.ev.startMs,
        updated_at: v.updatedMs, direct_link: null, diff: '0', market_depth: null, reference_market_depth: round2(rand(500, 20000)),
      };
    });
    return { limit: perPage, valuebets, events, eventsCurrentScore: {} };
  }
}

export function createMockRouter({ errorRate = 0.004 } = {}) {
  const router = express.Router();
  const worlds = { pr: new World('prematch'), lv: new World('live') };
  router.use(express.urlencoded({ extended: false, limit: '200kb' }));

  const handle = kind => (req, res) => {
    const world = worlds[req.params.host];
    if (!world) return res.status(404).json({ message: 'Not found' });
    const token = req.body?.access_token;
    if (!token || token === 'invalid') return res.status(401).json({ message: 'Unauthorized' });
    if (token === 'unpaid') return res.status(402).json({ message: 'Payment required' });
    if (!req.body['search_filter[]']) return res.status(400).json({ message: 'search_filter[] is required' });
    const r = Math.random();
    if (r < errorRate / 4) return res.status(429).json({ message: 'Rate limit exceeded' });
    if (r < errorRate) return res.status(503).json({ message: 'Service temporarily unavailable' });
    const perPage = Math.min(Number(req.body.per_page) || 20, 30);
    const ex = req.body['excluded_bets[]'];
    const excluded = new Set(Array.isArray(ex) ? ex : ex ? [ex] : []);
    world.advance(Date.now());
    const delay = rand(60, world.mode === 'live' ? 400 : 900);
    setTimeout(() => res.json(kind === 'arbs' ? world.arbResponse(perPage, excluded) : world.valuebetResponse(perPage, excluded)), delay);
  };

  router.post('/:host/api/v1/arbs/bot_pro_search', handle('arbs'));
  router.post('/:host/api/v2/valuebets/bot_pro_search', handle('valuebets_v2'));
  return router;
}
