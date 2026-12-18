export const MIN_ODDS_GAP = 0.10;

// Compare the unrounded price difference. Decimal subtraction can put an
// exact 0.10 gap just below the boundary (e.g. 1.90 - 1.80).
export function passesOddsGap(oddsDiff) {
  return Number.isFinite(oddsDiff) && Math.abs(oddsDiff) >= MIN_ODDS_GAP - 1e-12;
}
