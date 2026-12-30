import { pool } from "../db/pool.js";
import { ensureLineSchema, saveGames } from "./store.js";
import { parseTipicoGameList, renderedFixture } from "./tipico.js";
import { selectTipicoGames } from "./tipicoList.js";
import { recordScan } from "./scans.js";

const nba = "https://sports.tipico.de/de/alle/basketball/usa/nba";

// Schedule freshness and price freshness are independent. Never write a
// cached fixture back to the list, even if its player page was successful.
export async function tipicoSchedule(html, url, scan, at) {
  await ensureLineSchema();
  const stats = {};
  const structured = parseTipicoGameList(html, url, stats);
  const games = new Map(structured.map(g => [g.gameId, g]));
  const enhanced = scan?.mode === "nba-list" && url.replace(/\/$/, "") === nba;
  const rows = enhanced && Array.isArray(scan.events) ? scan.events.slice(0, 100) : [];
  const ids = [...games.keys(), ...rows.map(r => r?.gameId).filter(id => typeof id === "string")];
  const { rows: fixtures } = await pool.query(`SELECT game_id, teams_key, game_name, start_time, listed_at
    FROM line_games WHERE book='tipico' AND (game_id=ANY($1::text[]) OR
      (listed_at BETWEEN $2::timestamptz - interval '24 hours' AND $2 AND start_time>$2))`, [ids,at]);
  const known = new Map(fixtures.map(g => [g.game_id,g]));
  const rejected = new Set();
  let rendered = 0;
  for (const row of rows) {
    const current = games.get(row?.gameId);
    if (current && !row.live && current.startTime) continue;
    const g = renderedFixture(row, known.get(row?.gameId), at);
    if (!g || (current && current.teamsKey !== g.teamsKey)) {
      stats.unparsed++;
      rejected.add(row?.gameId);
      continue;
    }
    if (!current) {
      games.set(g.gameId, g);
      rendered++;
    } else {
      current.startTime ??= g.startTime;
      current.live ||= g.live;
    }
    if (g.live) await recordScan("tipico", g.gameId, "live", at);
  }
  const listed = [...games.values()];
  for (const g of listed) g.startTime ??= known.get(g.gameId)?.start_time?.toISOString() ?? null;
  await saveGames("tipico", listed, at);
  // A valid structured list (including an entirely live slate) supersedes
  // the previous schedule. Rendered rows alone may cover only the viewport.
  const liveOnly = listed.length > 0 && listed.every(g => g.live);
  const complete = (structured.length > 0 || liveOnly) && !stats.unparsed;
  if (complete) {
    await pool.query(`UPDATE line_games SET listed_at=NULL WHERE book='tipico'
      AND listed_at <= $1 AND NOT (game_id=ANY($2::text[]))`, [at,[...games.keys()]]);
  }
  const candidates = [];
  if (enhanced && !complete) {
    for (const g of fixtures) {
      if (games.has(g.game_id) || rejected.has(g.game_id) || !/^\d{1,15}$/.test(g.game_id) ||
          !g.listed_at || g.listed_at > at || at - g.listed_at > 86400000 || !(g.start_time > at)) continue;
      candidates.push({ gameId:g.game_id, gameName:g.game_name, startTime:g.start_time.toISOString(),
        url:`${nba}/event/${g.game_id}?t=match&eventPanelMode=2` });
    }
  }
  const states = new Map((await pool.query(`SELECT game_id,live_at,pre_until,scheduled FROM line_scans
    WHERE book='tipico' AND game_id=ANY($1::text[])`, [[...listed,...candidates].map(g=>g.gameId)])).rows.map(r=>[r.game_id,r]));
  const saved = candidates.filter(g => {
    const state = states.get(g.gameId);
    return !state?.live_at && (!state?.scheduled || state.scheduled > at);
  });
  const source = structured.length ? (rendered ? "JSON-LD + rendered" : "JSON-LD") :
    rendered ? "Rendered" : saved.length ? "Saved games" : "Unavailable";
  const schedule = { source, structured:structured.length, rendered, cached:saved.length, unparsed:stats.unparsed };
  const upcoming = selectTipicoGames(listed,states,at,stats.unparsed,schedule);
  upcoming.push(...saved);
  upcoming.sort((a,b) => String(a.startTime).localeCompare(String(b.startTime)));
  return { upcoming, schedule };
}
