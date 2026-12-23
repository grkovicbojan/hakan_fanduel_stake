// Proportional pricing for the BetBurger spot-check form and API.
export function fairPrice(pinnacle, others) {
  const all = [pinnacle, ...others];
  if (all.some(o => !(o > 1))) return null;
  const sum = all.reduce((s, o) => s + 1 / o, 0);
  return { fair: pinnacle * sum, marginPct: (sum - 1) * 100 };
}
