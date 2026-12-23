// Shared ingestion for both Tipico views.
import crypto from "node:crypto";
import express from "express";
import { env } from "../config/env.js";
import { parseFanduelProps } from "./fanduelProps.js";
import { fanduelNbaGame, teamsKey } from "./normalize.js";
import { getGame, ingestPage, saveGames, savedPages } from "./store.js";
import {
  isTipicoUrl,
  parseTipicoGameList,
  parseTipicoPlayers,
  TIPICO_PLAYER_SECTIONS,
  TIPICO_CONTROLS,
  TIPICO_ROUND_MINUTES,
  tipicoGameId
} from "./tipico.js";

const REFERENCE = "fanduel";

/** Called by /api/scrape for every page the extension sends. Only FanDuel NBA game pages are read. */
export function ingestFanduelScrape(url, html) {
  const game = fanduelNbaGame(url);
  if (!game) return null;
  const live = /data-phase2-live="true"/.test(html);
  if (live) savedPages.emit("live", { ...game, at: new Date() });
  let parsed = parseFanduelProps(html);
  // A closed alt section must not suppress a complete main market.
  if (parsed.incomplete) {
    parsed = parseFanduelProps(html, { skipClosedExtras: true });
    if (parsed.incomplete || !parsed.sections.includes("main")) return null;
  }
  const { sections, rows } = parsed;
  return ingestPage({ book: REFERENCE, ...game, live, pageUrl: url, at: new Date(), sections, rows });
}

const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();
const collectorKeyOk = (given) => Boolean(env.tipicoCollectorKey) && crypto.timingSafeEqual(digest(given ?? ""), digest(env.tipicoCollectorKey));

export function createTipicoCollector() {
  const router = express.Router();

  // The Tipico collector extension sends Tipico pages here (public on api.weienwong.online, with its key).
  //   { kind: "list", url, html }  the NBA list page → saves the games, answers which game pages to open
  //                                 and which page sections hold the player bets, and how often to come back
  //   { kind: "game", url, html }  one game's player markets → saves its prices
  router.post("/collect", async (req, res, next) => {
    try {
      if (!collectorKeyOk(req.get("x-collector-key"))) return res.status(401).json({ message: "Wrong or missing collector key." });
      const { kind, url, html, scan } = req.body ?? {};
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
          controls: TIPICO_CONTROLS,
          roundMinutes: TIPICO_ROUND_MINUTES
        });
      }
      if (kind === "game") {
        const gameId = tipicoGameId(url);
        if (!gameId) return res.status(400).json({ message: "No game id in the address." });
        const parsed = parseTipicoPlayers(html);
        const players = new Set(parsed.rows.filter(r => r.market === "points" && r.source === "main").map(r => r.playerKey)).size;
        // Legacy clients send no scan metadata. A timed-out or stalled scan
        // must never move main_seen_at, refresh old prices or mark rows gone.
        if (scan && scan.complete !== true) {
          return res.json({ rows: 0, players, skipped: "Incomplete page; previous snapshot retained" });
        }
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
          confirmShrink: Boolean(scan),
          sections: parsed.sections,
          rows: parsed.rows
        });
        return res.json({ rows: result.skipped ? 0 : parsed.rows.length, players, ...result });
      }
      res.status(400).json({ message: 'kind must be "list" or "game".' });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
