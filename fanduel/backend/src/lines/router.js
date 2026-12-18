// /lines API for the "Tipico" page (FanDuel compared with another book by line).
import crypto from "node:crypto";
import express from "express";
import { env } from "../config/env.js";
import { compareOffers, fanduelOffers } from "./compare.js";
import { parseFanduelProps } from "./fanduelProps.js";
import { fanduelNbaGame, matchPlayerKeys, teamsKey } from "./normalize.js";
import {
  activeLines,
  bookStatus,
  getGame,
  ingestPage,
  mainlineHistory,
  mainlineSummary,
  recentMainlines,
  saveGames,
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
const MARKETS = { points: "Player Points", double_double: "Double Double", triple_double: "Triple Double" };
const BOOKS = ["tipico"];

/** Called by /api/scrape for every page the extension sends. Only FanDuel NBA game pages are read. */
export function ingestFanduelScrape(url, html) {
  const game = fanduelNbaGame(url);
  if (!game) return null;
  const { sections, rows, incomplete } = parseFanduelProps(html);
  if (incomplete) return null;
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
      const mainLineOnly = req.query.mainLineOnly === "1";
      const sameLineOnly = req.query.sameLineOnly === "1";
      const allLines = req.query.allLines === "1";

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
        // The same player can be written differently ("Cam Johnson" / "Cameron Johnson"): use FanDuel's key.
        const names = (rows) => new Map(rows.map((r) => [r.player_key, r.player_name]));
        const sameAs = matchPlayerKeys(names(g.fd), names(g.other));
        const other = g.other.map((r) => ({ ...toOffer(r), playerKey: sameAs.get(r.player_key) ?? r.player_key }));
        const fdOffers = fanduelOffers(g.fd.map(toOffer), { mainLineOnly });
        for (const c of compareOffers(fdOffers, other, { sameLineOnly, allLines })) {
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
            otherGameId: otherRow.game_id,
            otherPlayerKey: otherRow.player_key,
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
