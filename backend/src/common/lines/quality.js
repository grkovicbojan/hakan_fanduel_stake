// An extraordinary NBA main line is a reason to check its provenance,
// not a reason to round, move a decimal point or limit normal line gaps.
export const reviewAt = 60;
export const validLine = line => Number.isFinite(line) && line >= 0;
export const validPrice = odds => Number.isFinite(odds) && odds > 1;

export function comparableMains(a,b) {
  if (!validLine(a) || !validLine(b)) return false;
  return Math.max(a,b) < reviewAt || Math.max(a,b) <= 2*Math.min(a,b);
}

export function sameFixture(a,b) {
  return !a || !b || Math.abs(+new Date(a)-new Date(b)) <= 3600000;
}

// Record only the market label and observed numbers. Never store page HTML,
// account information or a bet slip in the diagnostic table.
export async function screenTipico(client, gameId, teamsKey, at, rows) {
  const unusual = rows.filter(r => r.market==="points" && r.source==="main" &&
    (!validLine(r.line) || !validPrice(r.odds) || r.line>=reviewAt));
  if (!unusual.length) return [];
  const {rows:references} = await client.query(`SELECT o.player_key,o.line
    FROM line_odds o JOIN line_games g USING(book,game_id)
    LEFT JOIN line_scans s USING(book,game_id)
    WHERE o.book='fanduel' AND g.teams_key=$1 AND o.market='points' AND o.source='main'
      AND o.player_key=ANY($2::text[]) AND o.gone_at IS NULL AND o.suspended_at IS NULL AND s.live_at IS NULL
      AND o.last_seen_at>=$3::timestamptz-interval '10 minutes'
      AND o.last_seen_at>=coalesce(g.main_seen_at,g.last_seen_at)
    GROUP BY o.game_id,o.player_key,o.line`, [teamsKey,unusual.map(r=>r.playerKey),at]);
  const held=[];
  for (const r of unusual) {
    if (held.includes(r.playerKey)) continue;
    const refs=references.filter(x=>x.player_key===r.playerKey);
    const ref=refs.length===1 ? refs[0].line : null;
    if (validPrice(r.odds) && comparableMains(ref,r.line)) continue;
    held.push(r.playerKey);
    const evidence=rows.filter(x=>x.playerKey===r.playerKey && x.market==="points" && x.source==="main")
      .map(x=>({line:x.line, side:x.side, odds:x.odds, label:x.rawLabel?.slice(0,240)}));
    await client.query(`INSERT INTO line_reviews(book,game_id,player_key,at,reference_line,quotes)
      VALUES('tipico',$1,$2,$3,$4,$5)`,[gameId,r.playerKey,at,ref,JSON.stringify(evidence)]);
  }
  return held;
}

// The page can replace both line labels before it replaces either price.
// Never treat a copied pair on a new line as an immediately tradable quote.
// A changed pair, a corroborating ALT, or a subsequent complete read confirms it.
export function switchingPlayers(rows, existing, quick, pending = []) {
  const groups = Map.groupBy(rows.filter(r => r.market === "points"), r => r.playerKey);
  const old = Map.groupBy([...existing.values()].filter(r => !r.gone_at && r.market === "points" && r.source === "main"), r => r.player_key);
  const hold = new Set();
  for (const [key,quotes] of groups) {
    const main = quotes.filter(r=>r.source==="main");
    if (!main.length) continue;
    if (new Set(main.map(r=>r.line)).size!==1) { hold.add(key); continue; }
    const previous = old.get(key);
    if (!previous?.length || previous.some(r=>r.line===main[0].line)) continue;
    if (!main.every(r=>previous.some(p=>p.side===r.side && p.odds===r.odds))) continue;
    const alt = quotes.filter(r=>r.source==="alt" && r.line===main[0].line);
    const confirmed = alt.some(a=>main.some(m=>m.side===a.side && m.odds===a.odds));
    if (!confirmed && (quick || (alt.length && !pending?.includes(key)))) hold.add(key);
  }
  return hold;
}
