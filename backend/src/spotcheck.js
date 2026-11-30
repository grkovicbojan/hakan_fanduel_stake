// A spot check is a person comparing the websites by hand: Pinnacle's price
// on both (or all three) sides of a market, and Betano/Stoiximan's price on
// one side. Then: should BetBurger have shown it, and did it?
//
// The fair price uses the proportional method (each side's implied
// probability divided by their sum). BetBurger does not say which method it
// uses, so small differences near the edge are expected.
export function analyseSpotCheck({ pinnacleOdds, pinnacleOtherOdds, softOdds }) {
  const all = [pinnacleOdds, ...pinnacleOtherOdds];
  const sum = all.reduce((s, o) => s + 1 / o, 0);
  const fairOdds = pinnacleOdds * sum;
  const expected = softOdds > fairOdds ? 'valuebet' : softOdds > pinnacleOdds ? 'above_pinnacle_only' : 'none';
  return {
    fairOdds,
    marginPct: (sum - 1) * 100,
    expected,
    edgePct: (softOdds / fairOdds - 1) * 100,
  };
}

const odds = (x, name) => {
  const n = Number(x);
  if (!(n > 1 && n < 1000)) throw new Error(`${name} must be decimal odds above 1`);
  return n;
};

export function validateSpotCheck(input, nowMs) {
  const others = (Array.isArray(input.pinnacleOtherOdds) ? input.pinnacleOtherOdds : String(input.pinnacleOtherOdds ?? '').split(/[\s,;]+/))
    .filter(x => x !== '' && x != null)
    .map(x => odds(x, 'Pinnacle other side'));
  if (others.length < 1 || others.length > 2) throw new Error('Give Pinnacle\'s price on the other side (2-way market) or the other two sides (3-way)');
  const checkedMs = input.checkedMs != null && input.checkedMs !== '' ? Number(input.checkedMs) : nowMs;
  if (!Number.isFinite(checkedMs) || checkedMs > nowMs + 60_000) throw new Error('Check time is not valid');
  const found = ['yes', 'no', 'unsure'].includes(input.found) ? input.found : null;
  if (!found) throw new Error('Say whether BetBurger showed it: yes, no or unsure');
  const text = (x, max = 200) => (x == null ? null : String(x).trim().slice(0, max) || null);
  return {
    checkedMs,
    mode: input.mode === 'live' ? 'live' : 'prematch',
    sport: text(input.sport, 60),
    event: text(input.event),
    market: text(input.market),
    pinnacleOdds: odds(input.pinnacleOdds, 'Pinnacle price'),
    pinnacleOtherOdds: others,
    softBookmaker: text(input.softBookmaker, 60),
    softOdds: odds(input.softOdds, 'Betano/Stoiximan price'),
    found,
    opportunityKey: text(input.opportunityKey, 300),
    note: text(input.note, 1000),
  };
}
