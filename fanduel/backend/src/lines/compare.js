// The client's comparison rules (requirements sections 2–4, 7, 8, 11). Pure functions, no database.
//
// Over: a lower line is better. Under: a higher line is better.
//   same line           → higher odds only by default; exact-line mode includes all prices
//   better line         → always returned unless exact-line mode is on
//   worse line          → only in allLines mode
// The UI requests allLines so equal and lower prices aren't discarded before filtering.
// FanDuel lines with one side only get the other side calculated: fair = odds × 1.07, opposite = fair ÷ (fair − 1).

export const MARGIN_FACTOR = 1.07;
export const SIMILAR_ODDS = 0.1;
const EPS = 1e-9; // decimal odds from American odds are not exact in binary; ≥ and > must not flip on that

export const TYPES = {
  better_higher: "Better line, higher odds",
  better_similar: "Better line, similar odds",
  better_lower: "Better line, lower odds",
  same_higher: "Same line, higher odds",
  same_equal: "Same line, equal odds",
  same_lower: "Same line, lower odds",
  worse: "Worse line",
  combo_higher: "Higher odds",
  combo_equal: "Equal odds",
  combo_lower: "Lower odds"
};

/** Requirements section 7. No rounding. */
export function calculatedOpposite(odds) {
  const fair = odds * MARGIN_FACTOR;
  return fair / (fair - 1);
}

/**
 * FanDuel's offers per player and market, with missing opposite sides calculated.
 * When the main line and an alt line give the same line and side, the higher price is kept
 * unless the user requests only the actual main market.
 * @param {Array<{ playerKey, playerName, market, side, line, odds, source }>} rows
 * @param {{ mainLineOnly?: boolean }} [options]
 * @returns {Array<{ playerKey, playerName, market, side, line, odds, source, calculated: boolean }>}
 */
export function fanduelOffers(rows, { mainLineOnly = false } = {}) {
  const best = new Map();
  for (const r of rows) {
    // Filter before deduplication: a higher alt price can otherwise replace the real main price.
    if (mainLineOnly && (r.market !== "points" || r.source !== "main")) continue;
    const k = `${r.playerKey}|${r.market}|${r.side}|${r.line}`;
    const prev = best.get(k);
    if (!prev || r.odds > prev.odds) best.set(k, { ...r, calculated: false });
  }
  const out = [...best.values()];
  if (mainLineOnly) return out; // Only sides actually quoted in FanDuel's Player Points market.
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
 * @param {{ sameLineOnly?: boolean, allLines?: boolean }} [options]
 * @returns {keyof TYPES | null}
 */
export function classify(fd, other, { sameLineOnly = false, allLines = false } = {}) {
  if (fd.market !== other.market || fd.side !== other.side) return null;
  if (sameLineOnly && (fd.market !== "points" || fd.line !== other.line)) return null;
  if (fd.market !== "points") {
    if (other.odds > fd.odds + EPS) return "combo_higher";
    if (!allLines) return null;
    return other.odds < fd.odds - EPS ? "combo_lower" : "combo_equal";
  }
  if (other.line === fd.line) {
    if (other.odds > fd.odds + EPS) return "same_higher";
    if (!sameLineOnly && !allLines) return null;
    return other.odds < fd.odds - EPS ? "same_lower" : "same_equal";
  }
  const better = fd.side === "over" ? other.line < fd.line : other.line > fd.line;
  if (!better) return allLines ? "worse" : null;
  if (other.odds > fd.odds + EPS) return "better_higher";
  if (other.odds >= fd.odds - SIMILAR_ODDS - EPS) return "better_similar";
  return "better_lower";
}

/** Positive = better for the bettor on the other book. Null for yes/no markets. */
export function lineDifference(fd, other) {
  if (fd.market !== "points") return null;
  return fd.side === "over" ? fd.line - other.line : other.line - fd.line;
}

/**
 * Every FanDuel offer against every offer of the other book for the same player, market and side.
 * @returns {Array<{ type, typeLabel, fd, other, lineDiff, oddsDiff }>} lower-priced extras last.
 */
export function compareOffers(fdOffers, otherRows, options = {}) {
  const byKey = new Map();
  for (const o of fdOffers) {
    const k = `${o.playerKey}|${o.market}|${o.side}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(o);
  }
  const out = [];
  for (const other of otherRows) {
    for (const fd of byKey.get(`${other.playerKey}|${other.market}|${other.side}`) ?? []) {
      const type = classify(fd, other, options);
      if (!type) continue;
      out.push({ type, typeLabel: TYPES[type], fd, other, lineDiff: lineDifference(fd, other), oddsDiff: other.odds - fd.odds });
    }
  }
  return out.sort(byPriority);
}

const RANK = {
  better_higher: 0, better_similar: 0,
  same_higher: 1, same_equal: 1, same_lower: 1,
  combo_higher: 2, combo_equal: 2, combo_lower: 2,
  better_lower: 3, worse: 4
};

function byPriority(a, b) {
  return RANK[a.type] - RANK[b.type] || (b.lineDiff ?? 0) - (a.lineDiff ?? 0) || b.oddsDiff - a.oddsDiff;
}
