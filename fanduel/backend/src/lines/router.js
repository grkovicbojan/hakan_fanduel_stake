// /lines API for the "Tipico" page (FanDuel compared with another book by line).
import crypto from "node:crypto";
import express from "express";
import { env } from "../config/env.js";
import { compareMainLines } from "./compare.js";
import { parseFanduelProps } from "./fanduelProps.js";
import { fanduelNbaGame, teamsKey } from "./normalize.js";
import {
  activeLines,
  bookStatus,
  getGame,
  ingestPage,
  mainlineHistory,
  mainlineSummary,
  recentMainlines,
  saveGames,
  stakeStartTimes,
  startTimes
} from "./store.js";
import {
  isTipicoUrl,
  parseTipicoGameList,
  parseTipicoPlayers,
  TIPICO_PLAYER_SECTIONS,
  TIPICO_ROUND_MINUTES,
  tipicoGameId
} from "./tipico.js";

const REFERENCE = "fanduel";
const BOOKS = ["tipico"];

/** Called by /api/scrape for every page the extension sends. Only FanDuel NBA game pages are read. */
export function ingestFanduelScrape(url, html) {
  const game = fanduelNbaGame(url);
  if (!game) return null;
  let parsed = parseFanduelProps(html);
  // A closed alt section must not suppress a complete main market.
  if (parsed.incomplete) {
    parsed = parseFanduelProps(html, { mainOnly: true });
    if (parsed.incomplete || !parsed.rows.length) return null;
  }
  const { sections, rows } = parsed;
  return ingestPage({ book: REFERENCE, ...game, pageUrl: url, at: new Date(), sections, rows });
}

const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();
const collectorKeyOk = (given) => Boolean(env.tipicoCollectorKey) && crypto.timingSafeEqual(digest(given ?? ""), digest(env.tipicoCollectorKey));

export function createLinesRouter() {
  const router = express.Router();

  // The Tipico collector extension sends Tipico pages here (public on api.weienwong.online, with its key).
  //   { kind: "list", url, html }  the NBA list page → saves the games, answers which game pages to open
  //                                 and which page sections hold the player bets, and how often to come back
  //   { kind: "game", url, html }  one game's player markets → saves its prices
  router.post("/collect", async (req, res, next) => {
    try {
      if (!collectorKeyOk(req.get("x-collector-key"))) return res.status(401).json({ message: "Wrong or missing collector key." });
      const { kind, url, html } = req.body ?? {};
      if (typeof url !== "string" || !isTipicoUrl(url) || typeof html !== "string") {
        return res.status(400).json({ message: "Send { kind, url, html } for a Tipico page." });
      }
      const at = new Date();
      if (kind === "list") {
        const games = parseTipicoGameList(html, url);
        await saveGames("tipico", games, at);
        const upcoming = games
          .filter((g) => !g.startTime || new Date(g.startTime).getTime() > at.getTime())
          .sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
        return res.json({
          games: upcoming.map((g) => ({ url: g.url, name: g.gameName, startTime: g.startTime })),
          playerSections: TIPICO_PLAYER_SECTIONS,
          roundMinutes: TIPICO_ROUND_MINUTES
        });
      }
      if (kind === "game") {
        const gameId = tipicoGameId(url);
        if (!gameId) return res.status(400).json({ message: "No game id in the address." });
        const parsed = parseTipicoPlayers(html);
        const known = await getGame("tipico", gameId);
        if (!known && parsed.teams.length !== 2) return res.status(409).json({ message: "Unknown game: send the NBA list page first." });
        const result = await ingestPage({
          book: "tipico",
          gameId,
          teamsKey: known?.teams_key ?? teamsKey(...parsed.teams),
          gameName: known?.game_name ?? parsed.teams.join(" vs "),
          pageUrl: url,
          startTime: known?.start_time ?? null,
          at,
          sections: parsed.sections,
          rows: parsed.rows
        });
        return res.json({ rows: parsed.rows.length, ...result });
      }
      res.status(400).json({ message: 'kind must be "list" or "game".' });
    } catch (error) {
      next(error);
    }
  });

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
