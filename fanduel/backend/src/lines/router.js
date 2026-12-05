// /lines API for the "Tipico" page (FanDuel compared with another book by line).
import express from "express";
import { compareOffers, fanduelOffers } from "./compare.js";
import { parseFanduelProps } from "./fanduelProps.js";
import { fanduelNbaGame } from "./normalize.js";
import { activeLines, bookStatus, ingestPage, mainlineHistory, mainlineSummary, recentMainlines, startTimes } from "./store.js";

const REFERENCE = "fanduel";
const MARKETS = { points: "Player Points", double_double: "Double Double", triple_double: "Triple Double" };
const BOOKS = ["tipico"];

/** Called by /api/scrape for every page the extension sends. Only FanDuel NBA game pages are read. */
export function ingestFanduelScrape(url, html) {
  const game = fanduelNbaGame(url);
  if (!game) return null;
  const { sections, rows } = parseFanduelProps(html);
  return ingestPage({ book: REFERENCE, ...game, pageUrl: url, at: new Date(), sections, rows });
}

const toOffer = (r) => ({
  playerKey: r.player_key,
  playerName: r.player_name,
  market: r.market,
  side: r.side,
  line: r.line,
  odds: r.odds,
  source: r.source,
  row: r
});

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
      for (const r of lines) {
        if (r.book !== REFERENCE && r.book !== book) continue;
        const g = byGame.get(r.teams_key) ?? { fd: [], other: [] };
        (r.book === REFERENCE ? g.fd : g.other).push(r);
        byGame.set(r.teams_key, g);
      }
      const games = [...byGame].filter(([, g]) => g.fd.length && g.other.length);
      const starts = await startTimes(games.map(([k]) => k));
      const fdGameIds = [...new Set(games.flatMap(([, g]) => g.fd.map((r) => r.game_id)))];
      const mains = await mainlineSummary(REFERENCE, fdGameIds);
      const now = Date.now();

      const out = [];
      for (const [teamsKey, g] of games) {
        const start = starts.get(teamsKey) ?? null;
        if (start && new Date(start).getTime() <= now) continue; // pre-game only
        for (const c of compareOffers(fanduelOffers(g.fd.map(toOffer)), g.other.map(toOffer))) {
          const fdRow = c.fd.row;
          const otherRow = c.other.row;
          const m = mains.get(`${fdRow.game_id}|${fdRow.player_key}`);
          out.push({
            game: fdRow.game_name,
            startTime: start,
            player: c.fd.playerName,
            market: MARKETS[c.fd.market] ?? c.fd.market,
            side: c.fd.side,
            fdLine: c.fd.market === "points" ? c.fd.line : null,
            fdOdds: c.fd.odds,
            fdCalculated: c.fd.calculated,
            fdSource: c.fd.source,
            book,
            otherLine: c.other.market === "points" ? c.other.line : null,
            otherOdds: c.other.odds,
            lineDiff: c.lineDiff,
            oddsDiff: c.oddsDiff,
            type: c.type,
            typeLabel: c.typeLabel,
            updatedAt: maxDate(fdRow.changed_at, otherRow.changed_at),
            checkedAt: minDate(fdRow.last_seen_at, otherRow.last_seen_at),
            fdGameId: fdRow.game_id,
            playerKey: fdRow.player_key,
            openingLine: m?.first_line ?? null,
            openingCaptured: m?.opening_captured ?? false,
            currentMainline: m?.current_line ?? null,
            movement: m ? m.current_line - m.first_line : null,
            mainlineEntries: m?.entries ?? 0
          });
        }
      }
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
