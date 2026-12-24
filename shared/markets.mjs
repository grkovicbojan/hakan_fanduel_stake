// Common identities for the site, watch rules, notification text and history.
export const marketLabels = {
  main:"Main points", alt:"ALT points", milestone:"Milestones",
  double_double:"Double-double", triple_double:"Triple-double"
};
export const marketId = r => r.market==="points" ? r.source : r.market;
export function selectionLabel(r) {
  const market=marketId(r);
  if (market==="milestone") return (r.line + 0.5)+"+ points";
  if (market==="main" || market==="alt") return market.toUpperCase()+" "+r.side+" "+r.line;
  return (marketLabels[market] || market)+" · "+r.side;
}
