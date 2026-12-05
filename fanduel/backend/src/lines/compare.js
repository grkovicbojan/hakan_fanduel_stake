// The client's comparison rules (requirements sections 2–4, 7, 8, 11). Pure functions, no database.
//
// Over: a lower line is better. Under: a higher line is better.
//   same line           → shown when the other book's odds are higher than FanDuel's
//   better line         → shown when the other book's odds ≥ FanDuel's odds − 0.10 (higher odds: no limit)
//   worse line          → never shown
// Double Double / Triple Double → shown when the other book's odds are higher.
// FanDuel lines with one side only get the other side calculated: fair = odds × 1.07, opposite = fair ÷ (fair − 1).

export const MARGIN_FACTOR = 1.07;
export const SIMILAR_ODDS = 0.1;
const EPS = 1e-9; // decimal odds from American odds are not exact in binary; ≥ and > must not flip on that

export const TYPES = {
  better_higher: "Better line, higher odds",
  better_similar: "Better line, similar odds",
  same_higher: "Same line, higher odds",
  combo_higher: "Higher odds"
};

/** Requirements section 7. No rounding. */
export function calculatedOpposite(odds) {
  const fair = odds * MARGIN_FACTOR;
  return fair / (fair - 1);
}

/**
 * FanDuel's offers per player and market, with missing opposite sides calculated.
 * When the main line and an alt line give the same line and side, the higher price is kept
 * (so a result is only shown when the other book beats FanDuel's best price for that line).
 * @param {Array<{ playerKey, playerName, market, side, line, odds, source }>} rows
 * @returns {Array<{ playerKey, playerName, market, side, line, odds, source, calculated: boolean }>}
 */
export function fanduelOffers(rows) {
  const best = new Map();
  for (const r of rows) {
    const k = `${r.playerKey}|${r.market}|${r.side}|${r.line}`;
    const prev = best.get(k);
    if (!prev || r.odds > prev.odds) best.set(k, { ...r, calculated: false });
  }
  const out = [...best.values()];
  for (const r of [...out]) {
    if (r.market !== "points") continue;
    const other = r.side === "over" ? "under" : "over";
    if (best.has(`${r.playerKey}|${r.market}|${other}|${r.line}`)) continue;
    out.push({ ...r, side: other, odds: calculatedOpposite(r.odds), source: r.source, calculated: true });
  }
  return out;
}

/**
 * @param {{ side: string, line: number, odds: number, market: string }} fd   FanDuel offer
 * @param {{ side: string, line: number, odds: number, market: string }} other comparison book offer, same player/market/side
 * @returns {keyof TYPES | null}
 */
export function classify(fd, other) {
  if (fd.market !== other.market || fd.side !== other.side) return null;
  if (fd.market !== "points") return other.odds > fd.odds + EPS ? "combo_higher" : null;
  if (other.line === fd.line) return other.odds > fd.odds + EPS ? "same_higher" : null;
  const better = fd.side === "over" ? other.line < fd.line : other.line > fd.line;
  if (!better) return null;
  if (other.odds > fd.odds + EPS) return "better_higher";
  if (other.odds >= fd.odds - SIMILAR_ODDS - EPS) return "better_similar";
  return null;
}

/** Positive = better for the bettor on the other book. Null for yes/no markets. */
export function lineDifference(fd, other) {
  if (fd.market !== "points") return null;
  return fd.side === "over" ? fd.line - other.line : other.line - fd.line;
}

/**
 * Every FanDuel offer against every offer of the other book for the same player, market and side.
 * @returns {Array<{ type, typeLabel, fd, other, lineDiff, oddsDiff }>} better lines first.
 */
export function compareOffers(fdOffers, otherRows) {
  const byKey = new Map();
  for (const o of fdOffers) {
    const k = `${o.playerKey}|${o.market}|${o.side}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(o);
  }
  const out = [];
  for (const other of otherRows) {
    for (const fd of byKey.get(`${other.playerKey}|${other.market}|${other.side}`) ?? []) {
      const type = classify(fd, other);
      if (!type) continue;
      out.push({ type, typeLabel: TYPES[type], fd, other, lineDiff: lineDifference(fd, other), oddsDiff: other.odds - fd.odds });
    }
  }
  return out.sort(byPriority);
}

const RANK = { better_higher: 0, better_similar: 0, same_higher: 1, combo_higher: 2 };

function byPriority(a, b) {
  return RANK[a.type] - RANK[b.type] || (b.lineDiff ?? 0) - (a.lineDiff ?? 0) || b.oddsDiff - a.oddsDiff;
}
