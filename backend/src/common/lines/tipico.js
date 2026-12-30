// Reads Tipico pages (sports.tipico.de, German) as the Tipico extension sends them.
//
// NBA list page (https://sports.tipico.de/de/alle/basketball/usa/nba): the games are in the page's
// JSON-LD (schema.org SportsEvent: homeTeam, awayTeam, startDate, url ".../de/event/734096310").
//
// Match the source site's labels at the input boundary. All downstream markets use English names.
import { numericMarket } from "./researchMarkets.js";
import source from "../data/tipico-labels.json" with { type: "json" };
import { decodeEntities, playerKey, teamsKey } from "./normalize.js";

/** Game-page sections that hold the player bets (a pattern; the extension gets it from the server). */
export const TIPICO_PLAYER_SECTIONS = [source.playerSection, "player"].join("|");
/** Minutes between the extension's rounds (each round reloads the list and every game page once). */
export const TIPICO_ROUND_MINUTES = 5;
export const TIPICO_CONTROLS = {
  more: "show more|show all|view more|load more|show all players|more|" + source.more,
  overUnder: source.overUnder,
  points: source.points
};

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
export function parseTipicoGameList(html, pageUrl = "https://sports.tipico.de/de/alle/basketball/usa/nba", stats = {}) {
  stats.unparsed = 0;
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
      if (m[1].includes("SportsEvent")) stats.unparsed++;
      continue;
    }
    const items = Array.isArray(data) ? data : (data?.["@graph"] ?? [data]);
    if (!Array.isArray(items)) { stats.unparsed++; continue; }
    for (const e of items) {
      if (e?.["@type"] !== "SportsEvent") {
        if (JSON.stringify(e)?.includes("SportsEvent")) stats.unparsed++;
        continue;
      }
      if (e.about && !/basketball/i.test(e.about)) continue; // the NBA page sometimes lists a football game too
      const gameId = tipicoGameId(e.url);
      const home = String(e.homeTeam?.name ?? e.homeTeam ?? "").trim();
      const away = String(e.awayTeam?.name ?? e.awayTeam ?? "").trim();
      if (!gameId || !home || !away || home === away || [home,away].includes("[object Object]")) { stats.unparsed++; continue; }
      if (games.has(gameId)) continue;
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

// Accept only NBA row fields, never a navigation URL supplied by the page.
// Unknown times require a previously verified fixture with both teams matching.
export function renderedFixture(row, known, at) {
  const { gameId, live, home, away } = row ?? {};
  const team = name => typeof name === "string" && /^[\p{L}\p{M}\d .&'’-]{2,80}$/u.test(name);
  if (typeof gameId !== "string" || !/^\d{1,15}$/.test(gameId) || !team(home) || !team(away) || home === away) return null;
  const key = teamsKey(home,away);
  if (known && key !== known.teams_key) return null;
  const day = row.day === source.today || row.day === "today" ? row.today :
    row.day === source.tomorrow || row.day === "tomorrow" ? row.tomorrow : null;
  const date = row.startTime || day;
  const time = typeof date === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(date) ? Date.parse(date) : NaN;
  const valid = Number.isFinite(time) && time >= +at - 86400000 && time <= +at + 7*86400000;
  // A rendered clock must never move a known game past its original cutoff.
  const startTime = known?.start_time?.toISOString() ?? (valid ? new Date(time).toISOString() : null);
  if (!startTime && live !== true) return null;
  return { gameId, home, away, teamsKey:key, gameName:`${away} @ ${home}`, startTime, live:live === true,
    url:`https://sports.tipico.de/de/alle/basketball/usa/nba/event/${gameId}?t=match&eventPanelMode=2` };
}

const ODDS_ROW = 'data-testid="odds-row"';
const LABEL = /<span[^>]*>([^<]{3,160})<\/span>/g;
const BUTTON = /title="([^"]+)"[^>]*>[^<]*<\/div>(?:\s*<\/[a-z]+>)*\s*<div[^>]*>([\d.,]+)<\/div>/g;
const PLAYER = /^(.+?) \(([^()]+)\) (.+)$/;
const ALTERNATE = new RegExp(`\\balt\\b|alternate|${source.alternateSection}`, "i");

/** "1,75" → 1.75, "17" → 17 */
const tipicoOdds = (text) => {
  const value = String(text);
  const n = Number(value.includes(",") ? value.replace(/\./g, "").replace(",", ".") : value);
  return Number.isFinite(n) && n > 1 ? n : null;
};

/**
 * Player markets on a game page: points over/under (every line shown), Double-Double, Triple-Double.
 * @returns {{ sections: string[], rows: Array<{ section, source, market, side, line, odds, playerKey, playerName }>, teams: string[] }}
 * Keep the source distinct from the page section: a 25+ milestone must never replace Over 24.5.
 */
export function parseTipicoPlayers(html) {
  const rows = [];
  const sections = new Set();
  const teams = new Set();
  const thresholds = new Map();
  let alternateGroup = false;
  const text = String(html || "");
  // Each odds row belongs to the last label before it; its buttons run until the next odds row.
  const starts = [];
  for (let i = text.indexOf(ODDS_ROW); i >= 0; i = text.indexOf(ODDS_ROW, i + 1)) starts.push(i);
  for (const [n, at] of starts.entries()) {
    const before = text.slice(n ? starts[n - 1] : 0, at);
    const group = [...before.matchAll(/data-testid="([^"]+)-(?:collapsed|expanded)"/g)].at(-1);
    if (group) alternateGroup = ALTERNATE.test(group[1]);
    const header = before.lastIndexOf('data-testid="market-grouping-category-header"');
    if (header >= 0) {
      const title = before.slice(header).match(/^(?:[^>]*>\s*)+?([^<>]+)</)?.[1] ?? "";
      alternateGroup = Boolean(group && ALTERNATE.test(group[1])) || ALTERNATE.test(decodeEntities(title));
    }
    const labels = [...before.slice(-3000).matchAll(LABEL)];
    if (!labels.length) continue;
    const label = decodeEntities(labels[labels.length - 1][1]).replace(/\s+/g, " ").trim();
    const buttons = text.slice(at, starts[n + 1] ?? at + 6000);
    const p = label.match(PLAYER);
    if (!p) continue;
    const [, name, team, description] = p;
    const rest = description.replace(source.overUnder, "Over/Under")
      .replace(source.points, "Points").replace(source.assists,"Assists").replace(source.inGame, "in game");
    const prices = Object.fromEntries([...buttons.matchAll(BUTTON)].map((b) => [b[1], tipicoOdds(b[2])]));
    const key = playerKey(name);
    const push = (section, market, side, line, odds, origin = "line") => {
      if (!odds || !key) return;
      sections.add(section);
      teams.add(team.trim());
      rows.push({ section, source: origin, market, side, line, odds, rawLabel: label, playerKey: key, playerName: name.trim() });
    };
    let x;
    const yes = prices[source.yes] ?? prices.Y ?? prices.Yes;
    if ((x = rest.match(/^Over\/Under (\d+(?:[,.]\d+)?) Points$/i))) {
      const line = Number(x[1].replace(",", "."));
      const origin = alternateGroup ? "alt" : "main";
      if (!alternateGroup) {
        if (!thresholds.has(key)) thresholds.set(key, new Set());
        thresholds.get(key).add(line);
      }
      push(origin, "points", "over", line, prices["+"], origin);
      push(origin, "points", "under", line, prices["-"], origin);
    } else if ((x = rest.match(/^(\d+)\+ Points\??$/i))) {
      push("milestone", "points", "over", Number(x[1]) - 0.5, yes, "milestone");
    } else if ((x=rest.match(/^Over\/Under (\d+(?:[,.]\d+)?) (.+)$/i)) && numericMarket(x[2])) {
      const market=numericMarket(x[2]),origin=alternateGroup?'alt':'main';
      const line=Number(x[1].replace(",","."));
      const id=market+":"+key;
      if(!alternateGroup) {
        if (!thresholds.has(id)) thresholds.set(id,new Set());
        thresholds.get(id).add(line);
      }
      for(const [side,sign] of [["over","+"],["under","-"]])
        push(market+":"+origin,market,side,line,prices[sign],origin);
    } else if ((x=rest.match(/^([1-9]\d*)\+ ([^?]+)\??$/i)) && numericMarket(x[2])) {
      const market=numericMarket(x[2]);
      push(market+":milestone",market,"over",Number(x[1])-0.5,yes,"milestone");
    } else if (/^Double-Double in (?:the )?game\?$/i.test(rest)) {
      push("double_double", "double_double", "yes", 0, yes);
    } else if (/^Triple-Double in (?:the )?game\?$/i.test(rest)) {
      push("triple_double", "triple_double", "yes", 0, yes);
    }
  }
  // A plain Over/Under row is the regular full-game market. With multiple
  // unmarked thresholds, keep the prices for audit but don't guess which is main.
  for (const row of rows) {
    if (row.source === "main" && thresholds.get(row.market==="points"?row.playerKey:row.market+":"+row.playerKey).size > 1) row.source = "ambiguous";
  }
  // Preview and expanded sections can repeat the same quote. Treat them
  // as one price while keeping different sources and thresholds separate.
  const unique = new Map(rows.map(r => [[r.playerKey, r.market, r.side, r.line, r.source].join("|"), r]));
  return { sections: [...sections], rows: [...unique.values()], teams: [...teams] };
}
