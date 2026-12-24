import { ensureLineSchema } from "../../common/lines/store.js";
import { fanduelNbaGame } from "../../common/lines/normalize.js";
import { pool } from "../../common/db/pool.js";

// FanDuel's own list is authoritative even when no other book has a match.
export async function upcomingFixtures(extractedMatches) {
  // Keep positively identified delayed games open. Never reopen a live fixture.
  const extended = new Set(), closed = new Set();
  if (extractedMatches.length) {
    const fixtures = new Map();
    for (const item of extractedMatches) {
      const game = fanduelNbaGame(item.matchUrl);
      if (game) fixtures.set(game.gameId,{id:game.gameId,starts:item.startTime});
    }
    if (fixtures.size) {
      await ensureLineSchema();
      const status = await pool.query(`INSERT INTO line_scans(book,game_id,attempted_at,state,scheduled)
        SELECT 'fanduel',id,now(),'waiting',starts FROM jsonb_to_recordset($1) AS f(id text,starts timestamptz)
        ON CONFLICT(book,game_id) DO UPDATE SET scheduled=coalesce(excluded.scheduled,line_scans.scheduled)
        RETURNING game_id,live_at,pre_until>now() AS pre,scheduled`, [JSON.stringify([...fixtures.values()])]);
      for (const row of status.rows) {
        if (row.live_at) closed.add(row.game_id);
        else if (row.pre) extended.add(row.game_id);
        else if (row.scheduled && row.scheduled<=new Date()) closed.add(row.game_id);
      }
    }
  }
  return extractedMatches.filter(item => {
    const id = fanduelNbaGame(item.matchUrl)?.gameId;
    return !closed.has(id) && (extended.has(id) || !item.startTime || Date.parse(item.startTime)>Date.now());
  });
}
