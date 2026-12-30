// Shared ingestion for both Tipico views.
import crypto from "node:crypto";
import express from "express";
import { env } from "../config/env.js";
import { researchProps } from "./researchMarkets.js";
import { parseFanduelProps } from "./fanduelProps.js";
import { fanduelNbaGame, teamsKey } from "./normalize.js";
import { pool } from "../db/pool.js";
import { tipicoSchedule } from "./tipicoSchedule.js";
import { checkGame, recordScan } from "./scans.js";
import { getGame, ingestPage } from "./store.js";
import {
  isTipicoUrl,
  parseTipicoPlayers,
  TIPICO_PLAYER_SECTIONS,
  TIPICO_CONTROLS,
  TIPICO_ROUND_MINUTES,
  tipicoGameId
} from "./tipico.js";

const REFERENCE = "fanduel";

/** Called by /api/scrape for every page the extension sends. Only FanDuel NBA game pages are read. */
export function ingestFanduelScrape(url, html, checkedAt = null, quick = false) {
  const game = fanduelNbaGame(url);
  if (!game) return null;
  const live = /data-phase2-live="true"/.test(html);
  const at = checkedAt ?? new Date();
  if (live) return checkGame(REFERENCE,game.gameId,html,at).then(() => ({skipped:"Live game"}));
  const extra=researchProps(html);
  if (html.includes('data-research-market="true"')) {
    if (!extra.rows.length) return null;
    return (checkedAt?Promise.resolve(true):checkGame(REFERENCE,game.gameId,html,at)).then(ok=>ok?
      ingestPage({book:REFERENCE,...game,pageUrl:url,at,quick:true,...extra}):{skipped:'Game closed'});
  }
  let parsed = parseFanduelProps(html);
  // A closed alt section must not suppress a complete main market.
  if (parsed.incomplete) {
    parsed = parseFanduelProps(html, { skipClosedExtras: true });
    if (parsed.incomplete || !parsed.sections.includes("main")) return null;
  }
  // An empty points accordion is not evidence of a withdrawal.
  if (!parsed.sections.includes("main") && /aria-label="Player Points"/i.test(html)) return null;
  const sections=[...parsed.sections,...extra.sections],rows=[...parsed.rows,...extra.rows];
  const guard = checkedAt ? Promise.resolve(true) : checkGame(REFERENCE,game.gameId,html,at);
  return guard.then(async allowed => {
    if (!allowed) return { skipped:"Game closed" };
    const result = await ingestPage({ book: REFERENCE, ...game, live, quick, pageUrl: url, at, sections, rows,
      confirmShrink:true, unavailable:parsed.unavailable });
    if (result.incomplete) await recordScan(REFERENCE,game.gameId,"partial",at,result.incomplete);
    else if (!result.skipped) await recordScan(REFERENCE,game.gameId,
      rows.some(r => r.section === "main") ? "prices" : sections.includes("main") ? "suspended" : "missing",at);
    return result;
  });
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
        const { upcoming, schedule } = await tipicoSchedule(html, url, scan, at);
        return res.json({
          schedule,
          games: upcoming.map((g) => ({ url: g.url, name: g.gameName, startTime: g.startTime })),
          playerSections: TIPICO_PLAYER_SECTIONS,
          controls: TIPICO_CONTROLS,
          roundMinutes: TIPICO_ROUND_MINUTES
        });
      }
      if (kind === "game") {
        const gameId = tipicoGameId(url);
        if (!gameId) return res.status(400).json({ message: "No game id in the address." });
        if (!await checkGame("tipico",gameId,html,at)) return res.json({rows:0,players:0,skipped:"Game closed"});
        const parsed = parseTipicoPlayers(html);
        const players = new Set(parsed.rows.filter(r => r.market === "points" && r.source === "main").map(r => r.playerKey)).size;
        // Legacy clients send no scan metadata. A timed-out or stalled scan
        // must never move main_seen_at, refresh old prices or mark rows gone.
        if (scan && scan.complete !== true) {
          const state = scan.busy ? "loading" : scan.stalled ? "stalled" : scan.matched && !players ? "empty" :
            !html ? "missing" : "incomplete";
          await recordScan("tipico",gameId,state,at,scan);
          return res.json({ rows: 0, players, skipped: "Incomplete page; previous snapshot retained", state });
        }
        const known = await getGame("tipico", gameId);
        if (!known && parsed.teams.length !== 2) return res.status(409).json({ message: "Unknown game: send the NBA list page first." });
        if (!players && scan && !parsed.rows.some(r=>r.source==='main' && r.market!=='points')) {
          const state = html.includes('data-testid="odds-row"') ? "unparsed" : "empty";
          await recordScan("tipico",gameId,state,at,scan);
          return res.json({rows:0,players:0,skipped:"No complete player points prices",state});
        }
        const result = await ingestPage({
          book: "tipico",
          gameId,
          teamsKey: known?.teams_key ?? teamsKey(...parsed.teams),
          gameName: known?.game_name ?? parsed.teams.join(" vs "),
          pageUrl: url,
          startTime: known?.start_time ?? null,
          at,
          confirmShrink: Boolean(scan && players),
          sections: parsed.sections,
          rows: parsed.rows
        });
        const state = result.held ? "quarantined" : result.skipped ? "incomplete" : players ? "prices" : "empty";
        const saved = parsed.rows.filter(r=>r.source!=="main" || !result.held?.includes(r.playerKey));
        const accepted = result.skipped ? 0 : players-(result.held?.length ?? 0);
        await recordScan("tipico",gameId,state,at,{...scan,held:result.held?.length,accepted});
        return res.json({ rows: result.skipped ? 0 : saved.length, players:accepted, state, ...result });
      }
      res.status(400).json({ message: 'kind must be "list" or "game".' });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
