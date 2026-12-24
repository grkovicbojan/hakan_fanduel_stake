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

/** "Cameron Johnson" → ["cameron", "johnson"]: accents, dots and Jr./Sr./II… removed. */
function nameParts(name) {
  return String(name ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z\s-]/g, "")
    .split(/[\s-]+/)
    .filter((p) => p && !["jr", "sr", "ii", "iii", "iv"].includes(p));
}

/** Same person, written differently: "Cam Johnson" / "Cameron Johnson", "Aday Mara" / "Aday Mara Gomez". */
function sameishName(a, b) {
  const [x, y] = [nameParts(a), nameParts(b)].sort((p, q) => p.length - q.length);
  if (x.length < 2) return false;
  if (x.every((p, i) => p === y[i])) return true; // one name is the other plus more names
  return x.length === y.length && x.at(-1) === y.at(-1) && x.slice(1, -1).join() === y.slice(1, -1).join() &&
    (x[0].startsWith(y[0]) || y[0].startsWith(x[0])) && Math.min(x[0].length, y[0].length) >= 3;
}

/**
 * For one game: the other book's players whose key FanDuel does not use, mapped to FanDuel's key when exactly one
 * FanDuel player of that game has a matching name. @param fd Map key → name  @param other Map key → name
 */
export function matchPlayerKeys(fd, other) {
  const map = new Map();
  for (const [key, name] of other) {
    if (fd.has(key)) continue;
    const hits = [...fd].filter(([, fdName]) => sameishName(name, fdName));
    if (hits.length === 1) map.set(key, hits[0][0]);
  }
  // Uniqueness must hold both ways: two short aliases cannot claim one athlete.
  const claims = new Map();
  for (const id of map.values()) claims.set(id,(claims.get(id) ?? 0)+1);
  for (const [key,id] of map) if (claims.get(id)>1 || other.has(id)) map.delete(key);
  return map;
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
