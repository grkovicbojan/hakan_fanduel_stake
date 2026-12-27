// All prices are decimal. Keep full precision until the presentation layer.
export const defaults = Object.freeze({ margin: 7, minimum: 2 });
export const validPercent = n => Number.isFinite(n) && n >= 0;
export const fairOdds = (price, alreadyFair = false, margin = defaults.margin) =>
  price == null ? null : price * (alreadyFair ? 1 : 1 + margin / 100);
export const valuePercent = (price, fair) => price && fair ? (price / fair - 1) * 100 : null;
export const direction = (reference, target) => target < reference ? "over" : target > reference ? "under" : null;
export const meets = (value, minimum) => Number.isFinite(value) && value > 0 &&
  (value >= minimum || minimum - value <= 1e-12);
export const betId = r => JSON.stringify([r.fdGame, r.tpGame, r.playerKey, "points", r.side, r.tpLine]);

// Interpolate only within observed support. A two-sided main anchors the
// curve using its normalized probability. Milestones remain original prices.
export function estimateCurve(input, target, side, margin = defaults.margin) {
  if (!Number.isInteger(target + 0.5)) return null;
  // An exact posted Over can imply Under only on half lines. The Over
  // has already been margin-adjusted before taking its complement.
  if (input.opposite != null) {
    if (side !== "under" || !(input.opposite > 1) || !Number.isFinite(input.opposite)) return null;
    const over = fairOdds(input.opposite,false,margin);
    const fair = 1 / (1 - 1 / over);
    if (!Number.isFinite(fair) || !(fair > 1)) return null;
    return { fair, samples:0, method:"alt-over-complement-v1", derived:true, low:fair, high:fair };
  }
  const curve = input.milestones.map(([x, odds]) => ({ x, p: 1 / fairOdds(odds, false, margin) }))
    .sort((a, b) => a.x - b.x);
  if (curve.length < 3 || curve.some((r, i) => !Number.isFinite(r.x) || !(r.p > 0 && r.p < 1) ||
    (i && (r.x <= curve[i-1].x || r.p > curve[i-1].p)))) return null;
  const samples = curve.length;
  const [x, over, under] = input.main ?? [];
  let anchored = false;
  if (Number.isInteger(x + 0.5) && over > 1 && under > 1 && !curve.some(k => k.x === x)) {
    const p = under / (over + under);
    const left = curve.findLast(k => k.x < x), right = curve.find(k => k.x > x);
    if (left && right && left.p > p && p > right.p) {
      curve.push({ x, p });
      curve.sort((a,b) => a.x-b.x);
      anchored = true;
    }
  }
  const lo = curve.findLast(r => r.x < target), hi = curve.find(r => r.x > target);
  if (!lo || !hi || hi.x - lo.x > 10 || lo.p === hi.p) return null;
  const logit = p => Math.log(p / (1 - p));
  const pos = (target - lo.x) / (hi.x - lo.x);
  const p = curve.find(r => r.x === target)?.p ??
    1 / (1 + Math.exp(-((1 - pos) * logit(lo.p) + pos * logit(hi.p))));
  const fair = prob => 1 / (side === "over" ? prob : 1 - prob);
  return { fair: fair(p), low: Math.min(fair(lo.p), fair(hi.p)), high: Math.max(fair(lo.p), fair(hi.p)),
    samples, lowerLine: lo.x, upperLine: hi.x, method: anchored ? "main-milestone-logit-v2" : "milestone-logit-v1", anchored };
}

// A model is supplemental information, never a posted selection. The raw
// candidates remain available for inspecting/favoriting below-cutoff bets.
export function priceRow(row, rules = defaults) {
  const { margin, minimum } = rules;
  const model = row.inputs ? estimateCurve(row.inputs, row.fdLine, row.side, margin) : row.model;
  const fair = model?.fair ?? fairOdds(row.fdOdds, row.alreadyFair, margin);
  const paired = row.fdLine != null && row.tpLine != null && row.fdGame && row.tpGame;
  const equal = !!paired && row.fdLine === row.tpLine;
  const value = equal && row.compatible !== false ? valuePercent(row.tpOdds, fair) : null;
  const different = !!paired && !equal && !row.superseded && row.side === direction(row.fdLine,row.tpLine);
  const qualifies = equal && !row.superseded && !row.model && row.fdOdds != null && row.tpOdds > row.fdOdds && meets(value, minimum);
  const mainDiff = row.reference != null && row.tpLine != null ? row.tpLine - row.reference : row.lineDiff;
  return { ...row, model, fair, value, equal, margin, mainDiff, relevant: different || qualifies,
    ev: row.verified ? value : null, bet: paired ? betId(row) : null };
}
