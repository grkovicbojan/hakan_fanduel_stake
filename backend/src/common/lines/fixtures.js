import {sameFixture,validPrice,validLine} from "./quality.js";

// Provider parsers supply normalized rows. Pair only one current fixture per
// provider for each pair of teams. Preserve unmatched quotes for inspection.
export function fixturesByBook(rows, { reference, comparison, market="points", includeExtras=false }) {
  const groups=new Map();
  for (const row of rows) {
    if (row.market!==market || row.calculated || !validPrice(row.odds) || !validLine(row.line) ||
        !["over","under"].includes(row.side)) continue;
    if (row.book!==reference && row.book!==comparison) continue;
    if (row.source!=="main" && !(includeExtras && row.book===reference)) continue;
    const key=row.teams_key;
    if (!groups.has(key)) groups.set(key,{reference:[],comparison:[]});
    groups.get(key)[row.book===reference?"reference":"comparison"].push(row);
  }
  for (const group of groups.values()) {
    const a=group.reference,b=group.comparison;
    group.paired=new Set(a.map(r=>r.game_id)).size===1 && new Set(b.map(r=>r.game_id)).size===1 &&
      sameFixture(a[0].start_time ?? a[0].scheduled,b[0].start_time ?? b[0].scheduled);
  }
  return groups;
}
