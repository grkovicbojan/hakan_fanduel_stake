import express from "express";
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
      res.json({ reference: REFERENCE, books: await bookStatus(), now: new Date().toISOString() });
    } catch (error) {
      next(error);
    }
  });

  router.get("/compare", async (req, res, next) => {
    try {
      const book = String(req.query.book || "tipico");
      if (!BOOKS.includes(book)) return res.status(400).json({ message: `Unknown book. Use one of: ${BOOKS.join(", ")}` });
      const lines = await activeLines();
      const byGame = new Map();
      const now = Date.now();
      for (const row of lines) {
        if (row.book !== REFERENCE && row.book !== book) continue;
        if (row.market !== "points" || row.source !== "main") continue;
        if (row.start_time && new Date(row.start_time).getTime() <= now) continue;
        const game = byGame.get(row.teams_key) ?? { fd: [], other: [] };
        (row.book === REFERENCE ? game.fd : game.other).push(row);
        byGame.set(row.teams_key, game);
      }
      // Team names alone cannot distinguish two active fixtures involving the same teams.
      const oneGame = (rows) => rows.length && rows.every((r) => r.game_id === rows[0].game_id);
      const games = [...byGame].filter(([, g]) => oneGame(g.fd) && oneGame(g.other));
      const starts = await stakeStartTimes(games.map(([key]) => key));
      const mains = await mainlineSummary(REFERENCE, games.map(([, g]) => g.fd[0].game_id));
      const out = [];
      for (const [key, game] of games) {
        const start = starts.get(key) ?? game.other[0].start_time ?? null;
        if (start && new Date(start).getTime() <= now) continue;
        for (const { fd, other, lineDiff, oddsDiff } of compareMainLines(game.fd, game.other)) {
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
          startTime: starts.get(r.teams_key) ?? null,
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
