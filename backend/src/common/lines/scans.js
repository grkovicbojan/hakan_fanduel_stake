import { pool } from "../db/pool.js";
import { ensureLineSchema, savedPages } from "./store.js";

// Attempts are diagnostic only. A missing group or a partial scan never
// refreshes a price or moves the last successful retrieval forward.
export async function recordScan(book, gameId, state, at, scan = {}) {
  await ensureLineSchema();
  const details = {};
  for (const key of ["initial","final","opened","more","groups","rows","headers","matched","busy","stalled","held","accepted"]) {
    if (Number.isSafeInteger(scan?.[key])) details[key] = scan[key];
  }
  await pool.query(`INSERT INTO line_scans(book,game_id,attempted_at,state,success_at,details,live_at)
    VALUES ($1,$2,$3,$4,CASE WHEN $4='prices' THEN $3::timestamptz END,$5,
      CASE WHEN $4='live' THEN $3::timestamptz END)
    ON CONFLICT(book,game_id) DO UPDATE SET attempted_at=$3,state=$4,details=$5,
      success_at=coalesce(excluded.success_at,line_scans.success_at),
      live_at=coalesce(line_scans.live_at,excluded.live_at)
      WHERE line_scans.attempted_at<=excluded.attempted_at AND line_scans.live_at IS NULL`, [book,gameId,at,state,details]);
}

export async function checkGame(book, gameId, html, at) {
  if (!gameId) return true;
  await ensureLineSchema();
  if (/data-phase2-live="true"/.test(html)) {
    if (book === "fanduel") savedPages.emit("live",{gameId,at});
    await recordScan(book,gameId,"live",at);
    return false;
  }
  const { rows:[known] } = await pool.query(`SELECT s.live_at,s.pre_until,
    coalesce(g.start_time,s.scheduled) AS starts
    FROM line_games g FULL JOIN line_scans s USING(book,game_id) WHERE book=$1 AND game_id=$2`,[book,gameId]);
  if (known?.live_at) return false;
  // Only a positive, event-specific pre-game signal may extend a scheduled cutoff.
  if (/data-phase2-pregame="true"/.test(html)) {
    await pool.query(`INSERT INTO line_scans(book,game_id,attempted_at,state,pre_until)
      VALUES($1,$2,$3,'pregame',$3::timestamptz+interval '90 seconds')
      ON CONFLICT(book,game_id) DO UPDATE SET pre_until=excluded.pre_until WHERE line_scans.live_at IS NULL`,[book,gameId,at]);
  } else if (known?.starts && known.starts <= at && !(known.pre_until>at)) return false;
  return true;
}
