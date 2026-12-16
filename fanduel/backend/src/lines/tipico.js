// Reads Tipico pages (sports.tipico.de, German) as the Tipico extension sends them.
//
// NBA list page (https://sports.tipico.de/de/alle/basketball/usa/nba): the games are in the page's
// JSON-LD (schema.org SportsEvent: homeTeam, awayTeam, startDate, url ".../de/event/734096310").
//
// Match the source site's labels at the input boundary. All downstream markets use English names.
import source from "../data/tipico-labels.json" with { type: "json" };
import { decodeEntities, playerKey, teamsKey } from "./normalize.js";

/** Game-page sections that hold the player bets (a pattern; the extension gets it from the server). */
export const TIPICO_PLAYER_SECTIONS = [source.playerSection, "player"].join("|");
/** Minutes between the extension's rounds (each round reloads the list and every game page once). */
export const TIPICO_ROUND_MINUTES = 5;

export function isTipicoUrl(url) {
  try {
    return /(^|\.)tipico\.(de|at|com)$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The game id in any Tipico event address (/de/event/734096310 or /de/alle/…/event/734096310?t=match). */
export function tipicoGameId(url) {
  return String(url ?? "").match(/\/event\/(\d+)/)?.[1] ?? null;
}

/**
 * @returns {Array<{ gameId, home, away, teamsKey, gameName, startTime, url }>} one entry per game
 */
export function parseTipicoGameList(html, pageUrl = "https://sports.tipico.de/de/alle/basketball/usa/nba") {
  // Game pages are opened the way Tipico's own links do (…/nba/event/<id>?t=match&eventPanelMode=2). The short
  // address in the JSON-LD (/de/event/<id>) stopped working on 2026-12-09: it showed a football page instead.
  const page = new URL(pageUrl);
  const listPath = page.pathname.replace(/\/+$/, "");
  const games = new Map();
  for (const m of String(html || "").matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch {
      continue;
    }
    const items = Array.isArray(data) ? data : (data?.["@graph"] ?? [data]);
    for (const e of items) {
      if (e?.["@type"] !== "SportsEvent") continue;
      if (e.about && !/basketball/i.test(e.about)) continue; // the NBA page sometimes lists a football game too
      const gameId = tipicoGameId(e.url);
      const home = String(e.homeTeam ?? "").trim();
      const away = String(e.awayTeam ?? "").trim();
      if (!gameId || !home || !away || games.has(gameId)) continue;
      const start = new Date(e.startDate);
      games.set(gameId, {
        gameId,
        home,
        away,
        teamsKey: teamsKey(home, away),
        gameName: `${away} @ ${home}`,
        startTime: Number.isFinite(start.getTime()) ? start.toISOString() : null,
        url: `${page.origin}${listPath}/event/${gameId}?t=match&eventPanelMode=2`
      });
    }
  }
  return [...games.values()];
}

const ODDS_ROW = 'data-testid="odds-row"';
const LABEL = /<span[^>]*>([^<]{3,160})<\/span>/g;
const BUTTON = /title="([^"]+)"[^>]*>[^<]*<\/div>(?:\s*<\/[a-z]+>)*\s*<div[^>]*>([\d.,]+)<\/div>/g;
const PLAYER = /^(.+?) \(([^()]+)\) (.+)$/;

/** "1,75" → 1.75, "17" → 17 */
const tipicoOdds = (text) => {
  const value = String(text);
  const n = Number(value.includes(",") ? value.replace(/\./g, "").replace(",", ".") : value);
  return Number.isFinite(n) && n > 1 ? n : null;
};

/**
 * Player markets on a game page: points over/under (every line shown), Double-Double, Triple-Double.
 * @returns {{ sections: string[], rows: Array<{ section, source, market, side, line, odds, playerKey, playerName }>, teams: string[] }}
 * Points lines use section "main", so a page with player points counts as complete (see store.js).
 */
export function parseTipicoPlayers(html) {
  const rows = [];
  const sections = new Set();
  const teams = new Set();
  const text = String(html || "");
  // Each odds row belongs to the last label before it; its buttons run until the next odds row.
  const starts = [];
  for (let i = text.indexOf(ODDS_ROW); i >= 0; i = text.indexOf(ODDS_ROW, i + 1)) starts.push(i);
  for (const [n, at] of starts.entries()) {
    const labels = [...text.slice(Math.max(0, at - 3000), at).matchAll(LABEL)];
    if (!labels.length) continue;
    const label = decodeEntities(labels[labels.length - 1][1]).replace(/\s+/g, " ").trim();
    const buttons = text.slice(at, starts[n + 1] ?? at + 6000);
    const p = label.match(PLAYER);
    if (!p) continue;
    const [, name, team, description] = p;
    const rest = description.replace(source.overUnder, "Over/Under")
      .replace(source.points, "Points").replace(source.inGame, "in game");
    const prices = Object.fromEntries([...buttons.matchAll(BUTTON)].map((b) => [b[1], tipicoOdds(b[2])]));
    const push = (section, market, side, line, odds) => {
      const key = playerKey(name);
      if (!odds || !key) return;
      sections.add(section);
      teams.add(team.trim());
      rows.push({ section, source: "line", market, side, line, odds, playerKey: key, playerName: name.trim() });
    };
    let x;
    const yes = prices[source.yes] ?? prices.Y ?? prices.Yes;
    if ((x = rest.match(/^Over\/Under (\d+(?:[,.]\d+)?) Points$/i))) {
      const line = Number(x[1].replace(",", "."));
      push("main", "points", "over", line, prices["+"]);
      push("main", "points", "under", line, prices["-"]);
    } else if ((x = rest.match(/^(\d+)\+ Points\??$/i))) {
      push("main", "points", "over", Number(x[1]) - 0.5, yes);
    } else if (/^Double-Double in (?:the )?game\?$/i.test(rest)) {
      push("double_double", "double_double", "yes", 0, yes);
    } else if (/^Triple-Double in (?:the )?game\?$/i.test(rest)) {
      push("triple_double", "triple_double", "yes", 0, yes);
    }
  }
  return { sections: [...sections], rows, teams: [...teams] };
}
