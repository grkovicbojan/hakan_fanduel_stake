// Reads the player markets the client wants from a FanDuel NBA game page, as the extension sends it
// (the market list, one <li> per market, accordions opened).
//
//   "Player Points"              main line, both sides: "Jayson Tatum, Over 25.5, -118 Odds"
//   "Jayson Tatum - Alt Points"  alternative lines:     "Jayson Tatum - Alt Points, 14.5 Over, -3500 Odds"
//   "Player Double Double"       yes only:              "Jayson Tatum, +124"
//   "Player Triple Double"       yes only:              "Nikola Jokic, +150"
//
//   "25+ Points"                whole-game milestone, equivalent to Over 24.5
// Keep all sources separate in storage. Only the Player Points main market is compared.
import { americanToDecimal, decodeEntities, playerKey } from "./normalize.js";

const HEADER = /aria-label="([^"]+)" role="button" aria-expanded="(true|false)"/;
const PRICE = /aria-label="([^"]+)" role="button" aria-selected="(?:true|false)"/g;

// A locked selection is still on the roster. Its disabled label has no
// line or price. Never infer either one from a neighbouring button.
const UNAVAILABLE = /aria-label="([^"]+)\. selection unavailable"[^>]*aria-disabled="true"/gi;
const LOCKED_POINTS = /^(.+) - Points, \1 (Over|Under)$/i;
const MAIN = /^(.+), (Over|Under) (\d+(?:\.\d+)?), ([+−-]?\d+|EVEN) Odds$/i;
const ALT = /^(.+) - Alt Points, (\d+(?:\.\d+)?) (Over|Under), ([+−-]?\d+|EVEN) Odds$/i;
const MILESTONE = /^([1-9]\d*)\+ Points$/;
const MILESTONE_PRICE = /^(?:(\d+)\+ Points, )?([^,]+), ([+−-]?\d+|EVEN)(?: Odds)?$/i;
const YES = /^(.+), ([+−-]?\d+|EVEN)$/i;
const COMBOS = { "Player Double Double": "double_double", "Player Triple Double": "triple_double" };

/**
 * @returns {{ incomplete: boolean, sections: string[], unavailable?:Array<{section:string,playerKey:string,playerName:string,side:string}>, rows: Array<{ section: string, source: string, market: string, side: string,
 *   line: number, odds: number, playerKey: string, playerName: string }> }}
 * Only a price or a named, explicitly disabled selection establishes a section.
 */
export function parseFanduelProps(html, { mainOnly = false, skipClosedExtras = false } = {}) {
  const rows = [], unavailable = [];
  const sections = new Set();
  for (const [, chunk] of String(html || "").matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const head = chunk.match(HEADER);
    if (!head) continue;
    const title = decodeEntities(head[1]).trim();
    if (mainOnly && title !== "Player Points") continue;
    const alt = title.match(/^(.+) - Alt Points$/);
    const milestone = title.match(MILESTONE);
    const combo = Object.hasOwn(COMBOS, title) && COMBOS[title];
    if (title !== "Player Points" && !alt && !milestone && !combo) continue;
    // A partial snapshot must not move the game's completeness timestamp or mark absent players gone.
    if (head[2] === "false" || /aria-label="Show more"|aria-busy="true"/i.test(chunk)) {
      if (skipClosedExtras && title !== "Player Points") continue;
      return { incomplete: true, sections: [], rows: [] };
    }
    for (const [,raw] of chunk.matchAll(UNAVAILABLE)) {
      const text = decodeEntities(raw).trim();
      if (title === "Player Points") {
        const match = text.match(LOCKED_POINTS);
        if (match) pause("main", match[1], match[2].toLowerCase());
      } else if ((milestone || combo) && text.startsWith(title + ", ")) {
        pause(combo || "milestone:" + milestone[1], text.slice(title.length + 2), combo ? "yes" : "over");
      }
    }
    const labels = [...chunk.matchAll(PRICE)].map((m) => decodeEntities(m[1]).trim());

    if (title === "Player Points") {
      for (const label of labels) {
        const m = label.match(MAIN);
        const odds = m && americanToDecimal(m[4]);
        if (!odds) continue;
        push("main", "main", "points", m[2], Number(m[3]), odds, m[1]);
      }
      continue;
    }

    if (milestone) {
      const threshold = Number(milestone[1]);
      for (const label of labels) {
        const m = label.match(MILESTONE_PRICE);
        if (!m || (m[1] && Number(m[1]) !== threshold)) continue;
        const odds = americanToDecimal(m[3]);
        if (odds) push("milestone:" + threshold, "milestone", "points", "over", threshold - 0.5, odds, m[2]);
      }
      continue;
    }

    if (alt) {
      for (const label of labels) {
        const m = label.match(ALT);
        const odds = m && americanToDecimal(m[4]);
        if (!odds || m[1] !== alt[1]) continue;
        push(`alt:${playerKey(m[1])}`, "alt", "points", m[3], Number(m[2]), odds, m[1]);
      }
      continue;
    }

    if (combo) {
      for (const label of labels) {
        const m = label.match(YES);
        const odds = m && americanToDecimal(m[2]);
        if (!odds) continue;
        push(combo, "combo", combo, "yes", 0, odds, m[1]);
      }
    }
  }
  return { incomplete: false, sections: [...sections], rows, unavailable };

  function pause(section, playerName, side) {
    const key = playerKey(playerName);
    if (!key) return;
    sections.add(section);
    unavailable.push({ section, playerKey:key, playerName, side });
  }

  function push(section, source, market, side, line, odds, name) {
    const key = playerKey(name);
    if (!key) return;
    sections.add(section);
    rows.push({ section, source, market, side: side.toLowerCase(), line, odds, playerKey: key, playerName: name.trim() });
  }
}
