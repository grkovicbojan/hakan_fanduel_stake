// Shared helpers for the line comparison (FanDuel vs Tipico and later other books).

/** "+124" → 2.24, "-118" → 1.8474…, "EVEN" → 2. Exact, no rounding. */
export function americanToDecimal(text) {
  const s = String(text ?? "").trim().replace(/−/g, "-");
  if (/^even$/i.test(s)) return 2;
  if (!/^[+-]?\d+$/.test(s)) return null;
  const n = Number(s);
  if (n >= 100) return 1 + n / 100;
  if (n <= -100) return 1 + 100 / -n;
  return null;
}

/** "Nikola Jokić Jr." → "nikolajokic". Same player on every book. */
export function playerKey(name) {
  return String(name ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z]/g, "");
}

const TEAM_ALIASES = { laclippers: "losangelesclippers", lalakers: "losangeleslakers" };

function teamKey(name) {
  const k = String(name ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  return TEAM_ALIASES[k] ?? k;
}

/**
 * Same format as match_website_infos.name ("bostonceltics-detroitpistons"),
 * so a game can be matched across books and with the start times already stored.
 */
export function teamsKey(teamA, teamB) {
  return [teamKey(teamA), teamKey(teamB)].sort((a, b) => a.localeCompare(b)).join("-");
}

/**
 * https://sportsbook.fanduel.com/basketball/nba/boston-celtics-@-detroit-pistons-36372155
 * → { gameId: "36372155", away: "Boston Celtics", home: "Detroit Pistons", teamsKey, gameName }
 */
export function fanduelNbaGame(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname !== "sportsbook.fanduel.com") return null;
  const m = u.pathname.match(/^\/basketball\/nba\/(.+)-@-(.+)-(\d+)\/?$/);
  if (!m) return null;
  const title = (slug) => slug.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  const away = title(m[1]);
  const home = title(m[2]);
  return { gameId: m[3], away, home, teamsKey: teamsKey(away, home), gameName: `${away} @ ${home}` };
}

export function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
