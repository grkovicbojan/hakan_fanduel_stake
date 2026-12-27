import express from "express";
import { pool } from "../../common/db/pool.js";
import { lastTipicoList } from "../../common/lines/tipicoList.js";
import { fixturesByBook } from "../../common/lines/fixtures.js";
import { compareMainLines } from "./compare.js";
import {
  activeLines, bookStatus, mainlineHistory, mainlineSummary, recentMainlines, stakeStartTimes, startTimes
} from "../../common/lines/store.js";

const REFERENCE = "fanduel";
const BOOKS = ["tipico"];

export function createLinesRouter() {
  const router = express.Router();
  router.get("/status", async (req, res, next) => {
    try {
      const books=await bookStatus();
      const {rows:reviews}=await pool.query(`SELECT DISTINCT ON (r.game_id,r.player_key) g.game_name,
        r.at,r.reference_line,r.quotes->0->>'line' as observed,r.player_key
        FROM line_reviews r JOIN line_games g USING(book,game_id) JOIN line_scans s USING(book,game_id)
        WHERE r.at>=now()-interval '10 minutes' AND s.state='quarantined' AND s.attempted_at=r.at
        ORDER BY r.game_id,r.player_key,r.at DESC`);
      res.json({ reference: REFERENCE, books, reviews, tipicoList:lastTipicoList(), now: new Date().toISOString() });
    } catch (error) {
      next(error);
    }
  });

  router.get("/compare", async (req, res, next) => {
    try {
      const book = String(req.query.book || "tipico");
      if (!BOOKS.includes(book)) return res.status(400).json({ message: `Unknown book. Use one of: ${BOOKS.join(", ")}` });
      const out = await mainComparisons(book);
      res.json({ book, rows: out, generatedAt: new Date().toISOString() });
    } catch (error) {
      next(error);
    }
  });

  router.get("/mainlines", async (req, res, next) => {
    try {
      const rows = await recentMainlines(REFERENCE);
      const starts = await startTimes([...new Set(rows.map((r) => r.teams_key))]);
      res.json({
        rows: rows.map((r) => ({
          game: r.game_name,
          fdGameId: r.game_id,
          startTime: r.fixture_start ?? starts.get(r.teams_key) ?? null,
          player: r.player_name,
          playerKey: r.player_key,
          openingLine: r.first_line,
          openingCaptured: r.opening_captured,
          firstAt: r.first_at,
          currentMainline: r.current_line,
          movement: r.current_line - r.first_line,
          entries: r.entries,
          lastChangeAt: r.last_change_at,
          lastSeenAt: r.last_seen_at
        }))
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/history", async (req, res, next) => {
    try {
      const gameId = String(req.query.gameId || "");
      const playerKey = String(req.query.playerKey || "");
      if (!gameId || !playerKey) return res.status(400).json({ message: "gameId and playerKey are required" });
      res.json({ rows: await mainlineHistory(REFERENCE, gameId, playerKey) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

const maxDate = (a, b) => (new Date(a) > new Date(b) ? a : b);
const minDate = (a, b) => (new Date(a) < new Date(b) ? a : b);

export async function mainComparisons(book = "tipico") {
  const lines = await activeLines();
  const now = Date.now();
  const upcoming = lines.filter(row => {
    const start = row.start_time ?? row.scheduled;
    return !start || +new Date(start)>now || row.pre_until>now;
  });
  const groups = fixturesByBook(upcoming,{reference:REFERENCE,comparison:book});
  const games = [...groups].filter(([,g])=>g.paired);
  const starts = await stakeStartTimes(games.map(([key]) => key));
  const mains = await mainlineSummary(REFERENCE, games.map(([, g]) => g.reference[0].game_id));
  const out = [];
  for (const [key, game] of games) {
    const start = game.reference[0].start_time ?? game.reference[0].scheduled ?? starts.get(key) ?? game.comparison[0].start_time ?? null;
    if (start && +new Date(start) <= now && !(game.reference[0].pre_until > now)) continue;
    for (const { fd, other, lineDiff, oddsDiff } of compareMainLines(game.reference, game.comparison)) {
      const m = mains.get(`${fd.game_id}|${fd.player_key}`);
      out.push({
        game: fd.game_name,
        startTime: start,
        player: fd.player_name,
        market: "Player Points",
        side: fd.side,
        fdLine: fd.line,
        fdOdds: fd.odds,
        fdCalculated: false,
        fdSource: fd.source,
        book,
        otherGameId: other.game_id,
        otherPlayerKey: other.player_key,
        otherSource: other.source,
        otherLine: other.line,
        otherOdds: other.odds,
        lineDiff,
        oddsDiff,
        updatedAt: maxDate(fd.changed_at, other.changed_at),
        checkedAt: minDate(fd.last_seen_at, other.last_seen_at),
        fdGameId: fd.game_id,
        playerKey: fd.player_key,
        openingLine: m?.first_line ?? null,
        openingCaptured: m?.opening_captured ?? false,
        currentMainline: fd.line,
        movement: m ? fd.line - m.first_line : null,
        mainlineEntries: m?.entries ?? 0
      });
    }
  }
  out.sort((a, b) => Math.abs(b.lineDiff) - Math.abs(a.lineDiff) ||
    a.game.localeCompare(b.game) || a.player.localeCompare(b.player) || a.side.localeCompare(b.side));
  return out;
}
