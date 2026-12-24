// Compare posted full-game Player Points main lines for one fixture.
// Never infer a missing side or select a line based on its odds.
import { comparableMains, validPrice, sameFixture } from "../../common/lines/quality.js";
import { matchPlayerKeys } from "../../common/lines/normalize.js";

function mainMarkets(rows) {
  const players = new Map();
  for (const row of rows) {
    if (row.market !== "points" || row.source !== "main" || row.calculated) continue;
    if (row.side !== "over" && row.side !== "under") continue;
    const key = row.player_key;
    if (!players.has(key)) players.set(key, { name: row.player_name, line: row.line, sides: new Map() });
    const player = players.get(key);
    // If the feed has conflicting main thresholds, don't cross-join the alternatives.
    if (player.line !== row.line) player.ambiguous = true;
    if (player.sides.has(row.side) && player.sides.get(row.side).odds !== row.odds) player.ambiguous = true;
    player.sides.set(row.side, row);
  }
  return players;
}

export function compareMainLines(fdRows, tipicoRows) {
  const fd = mainMarkets(fdRows);
  const tipico = mainMarkets(tipicoRows);
  const names = (players) => new Map([...players].map(([key, p]) => [key, p.name]));
  const aliases = matchPlayerKeys(names(fd), names(tipico));
  const results = [];
  for (const [key, other] of tipico) {
    const fdKey = aliases.get(key) ?? key;
    if (fdKey !== key && tipico.has(fdKey)) continue; // prefer an exact name
    const player = fd.get(fdKey);
    if (!player || player.ambiguous || other.ambiguous || player.line === other.line) continue;
    // FanDuel is the reference. Only the threshold determines the side.
    const lineDiff = other.line - player.line;
    const side = lineDiff < 0 ? "over" : "under";
    const fdRow = player.sides.get(side);
    const otherRow = other.sides.get(side);
    if (!fdRow || !otherRow || !validPrice(fdRow.odds) || !validPrice(otherRow.odds) ||
        !comparableMains(fdRow.line,otherRow.line) ||
        !sameFixture(fdRow.start_time ?? fdRow.scheduled,otherRow.start_time)) continue;
    results.push({ fd: fdRow, other: otherRow, lineDiff, oddsDiff: otherRow.odds - fdRow.odds });
  }
  return results;
}
