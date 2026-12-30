// Storage for the line comparison. New tables only (line_*); the old SportBet tables are not touched.
//
//   line_games            one row per game page per book; when it was last seen
//   line_odds             the last quote, with separate withdrawal and suspension timestamps
//   line_odds_history     append-only prices, suspensions, resumptions and withdrawals
//   line_mainline_history every change of a player's main line, append-only (opening line = first row
//                         with is_opening, when the line was seen to appear on a page that was already watched)
import { EventEmitter } from "node:events";
import { checkRoster } from "./fanduelRoster.js";
import { screenTipico, switchingPlayers } from "./quality.js";
import { pool } from "../db/pool.js";
import { logger } from "../lib/logger.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS line_games (
  book TEXT NOT NULL,
  game_id TEXT NOT NULL,
  teams_key TEXT NOT NULL,
  game_name TEXT NOT NULL,
  page_url TEXT NOT NULL,
  start_time TIMESTAMPTZ,
  first_seen_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL,
  main_seen_at TIMESTAMPTZ,
  PRIMARY KEY (book, game_id)
);
ALTER TABLE line_games ADD COLUMN IF NOT EXISTS fd_state jsonb;
ALTER TABLE line_games ADD COLUMN IF NOT EXISTS listed_at timestamptz;
ALTER TABLE line_games ADD COLUMN IF NOT EXISTS pending_sides text[];
ALTER TABLE line_games ADD COLUMN IF NOT EXISTS pending_since timestamptz;
CREATE TABLE IF NOT EXISTS line_reviews (
  id BIGSERIAL PRIMARY KEY, book text NOT NULL, game_id text NOT NULL, player_key text NOT NULL,
  at timestamptz NOT NULL, reference_line float8, quotes jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS line_scans (
  book TEXT NOT NULL, game_id TEXT NOT NULL, attempted_at timestamptz NOT NULL,
  success_at timestamptz, state TEXT NOT NULL, details jsonb NOT NULL DEFAULT '{}',
  live_at timestamptz, pre_until timestamptz, scheduled timestamptz, PRIMARY KEY(book,game_id)
);
ALTER TABLE line_scans ADD COLUMN IF NOT EXISTS clock_at timestamptz;
ALTER TABLE line_scans ADD COLUMN IF NOT EXISTS clock_status text;
CREATE TABLE IF NOT EXISTS line_odds (
  book TEXT NOT NULL,
  game_id TEXT NOT NULL,
  player_key TEXT NOT NULL,
  market TEXT NOT NULL,
  side TEXT NOT NULL,
  line DOUBLE PRECISION NOT NULL,
  source TEXT NOT NULL,
  section TEXT NOT NULL,
  player_name TEXT NOT NULL,
  odds DOUBLE PRECISION NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL,
  gone_at TIMESTAMPTZ,
  PRIMARY KEY (book, game_id, player_key, market, side, line, source)
);
ALTER TABLE line_odds ADD COLUMN IF NOT EXISTS suspended_at timestamptz;
CREATE TABLE IF NOT EXISTS line_odds_history (
  id BIGSERIAL PRIMARY KEY,
  book TEXT NOT NULL,
  game_id TEXT NOT NULL,
  player_key TEXT NOT NULL,
  market TEXT NOT NULL,
  side TEXT NOT NULL,
  line DOUBLE PRECISION NOT NULL,
  source TEXT NOT NULL,
  odds DOUBLE PRECISION,
  event TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS line_odds_history_lookup ON line_odds_history (book, game_id, player_key, market, at);
CREATE TABLE IF NOT EXISTS line_mainline_history (
  id BIGSERIAL PRIMARY KEY,
  book TEXT NOT NULL,
  game_id TEXT NOT NULL,
  player_key TEXT NOT NULL,
  market TEXT NOT NULL,
  player_name TEXT NOT NULL,
  line DOUBLE PRECISION NOT NULL,
  over_odds DOUBLE PRECISION,
  under_odds DOUBLE PRECISION,
  is_opening BOOLEAN NOT NULL DEFAULT FALSE,
  at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS line_mainline_history_lookup ON line_mainline_history (book, game_id, player_key, market, at);
`;

let schemaReady = null;
export function ensureLineSchema() {
  schemaReady ??= pool.query(SCHEMA).catch((error) => {
    schemaReady = null;
    throw error;
  });
  return schemaReady;
}

// A line counts as the real opening line only if the same page, with the main-line market loaded,
// was seen this recently before the player's line first appeared.
const OPENING_WINDOW_MS = 15 * 60_000;

export const savedPages = new EventEmitter();
const queues = new Map();

/**
 * Saves one scraped page of one book. Pages of the same game are saved one after another.
 * @param {{ book: string, gameId: string, teamsKey: string, gameName: string, pageUrl: string, startTime?: string|null,
 *   at: Date, sections: string[], quick?:boolean, confirmShrink?:boolean, unavailable?:Array<{section:string,playerKey:string,playerName:string,side:string}>, rows: Array<{ section, source, market, side, line, odds, playerKey, playerName }> }} page
 */
export function ingestPage(page) {
  const key = `${page.book}|${page.gameId}`;
  const run = (queues.get(key) ?? Promise.resolve()).then(() => ingestNow(page));
  const settled = run.catch((error) => {
    logger.error("LINES ingest failed", { book: page.book, gameId: page.gameId, error: error.message });
  });
  queues.set(key, settled);
  settled.finally(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return run;
}

const keyOf = (r) => `${r.player_key ?? r.playerKey}|${r.market}|${r.side}|${r.line}|${r.source}`;

async function ingestNow({ book, gameId, teamsKey, gameName, pageUrl, startTime = null, at, sections, rows, live = false, quick = false, confirmShrink = false, unavailable = [] }) {
  await ensureLineSchema();
  if (live) {
    if (book==="fanduel") savedPages.emit("live", { book, gameId, at });
    await pool.query(`INSERT INTO line_scans(book,game_id,attempted_at,state,live_at) VALUES($1,$2,$3,'live',$3)
      ON CONFLICT(book,game_id) DO UPDATE SET state='live',live_at=least(line_scans.live_at,$3)`,[book,gameId,at]);
    return { skipped: "Live game" };
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const prev = (
      await client.query("SELECT last_seen_at, main_seen_at, pending_sides, pending_since, fd_state FROM line_games WHERE book = $1 AND game_id = $2 FOR UPDATE", [book, gameId])
    ).rows[0];
    if ((await client.query("SELECT 1 FROM line_scans WHERE book=$1 AND game_id=$2 AND live_at IS NOT NULL",[book,gameId])).rowCount) {
      await client.query("ROLLBACK");
      return { skipped: "Game closed" };
    }
    if (prev && (prev.last_seen_at >= at || (confirmShrink && prev.fd_state?.seen >= +at))) {
      await client.query("ROLLBACK");
      return { skipped: "older than the last saved page" };
    }
    const hasMain = sections.includes("main");
    const auxiliary = !hasMain && rows.length>0 && rows.every(r=>["rebounds","assists","pra"].includes(r.market));
    const held = book==="tipico" ? await screenTipico(client,gameId,teamsKey,at,rows) : [];
    if (book === "tipico" && confirmShrink && prev?.main_seen_at) {
      // Compare players and sides, not thresholds: genuine line moves must
      // still be applied immediately. A network retry is not a second scan.
      const sides = [...new Set(rows.filter(r => r.market === "points" && r.source === "main")
        .map(r => r.playerKey + ":" + r.side))].sort();
      const previous = await client.query(
        `SELECT count(DISTINCT (player_key,side))::int AS n FROM line_odds
         WHERE book=$1 AND game_id=$2 AND source='main' AND market='points' AND gone_at IS NULL`, [book, gameId]);
      if (sides.length < previous.rows[0].n) {
        const age = at - prev.pending_since;
        const same = prev.pending_since && age <= 12 * 60000 &&
          JSON.stringify(prev.pending_sides) === JSON.stringify(sides);
        if (!same || age < 60000 || !sides.length) {
          if (!same) await client.query(
            "UPDATE line_games SET pending_sides=$3,pending_since=$4 WHERE book=$1 AND game_id=$2",
            [book, gameId, sides, at]);
          await client.query("COMMIT");
          return { skipped: "Fewer main prices; awaiting a second complete scan", ...(held.length && {held}) };
        }
      }
    }
    if (held.length) {
      rows = rows.filter(r=>r.source!=="main" || !held.includes(r.playerKey));
      if (!rows.some(r=>r.source==="main")) {
        await client.query("COMMIT");
        return { skipped:"Unverified player points held", held };
      }
    }
    const existing = new Map((await client.query(
      "SELECT player_key, player_name, market, side, line, source, section, odds, gone_at, suspended_at FROM line_odds WHERE book = $1 AND game_id = $2",
      [book, gameId]
    )).rows.map(r => [keyOf(r), r]));
    // Do not splice a partial extras-only repaint into a recent MAIN page.
    // A new game can still publish its milestones before its first MAIN.
    const checkMain = hasMain || (prev?.main_seen_at && at - prev.main_seen_at < 600000);
    const fd = book === "fanduel" && checkMain && (confirmShrink || (hasMain && unavailable.length))
      ? checkRoster(existing, rows, unavailable, prev?.fd_state, at, quick) : null;
    const locked = new Set(unavailable.map(r => [r.section,r.playerKey,r.side].join("|")));
    if (fd?.incomplete) {
      // A partial roster can suspend a known price but never renew a price,
      // publish an opening, or withdraw players we did not actually see.
      rows = [];
      sections = [];
    } else if (!auxiliary || !prev) await client.query(
      `INSERT INTO line_games (book, game_id, teams_key, game_name, page_url, start_time, first_seen_at, last_seen_at, main_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, CASE WHEN $8::boolean THEN $7::timestamptz END)
       ON CONFLICT (book, game_id) DO UPDATE SET
         teams_key = EXCLUDED.teams_key, game_name = EXCLUDED.game_name, page_url = EXCLUDED.page_url,
         start_time = COALESCE(EXCLUDED.start_time, line_games.start_time), last_seen_at = EXCLUDED.last_seen_at,
         pending_sides = NULL, pending_since = NULL,
         main_seen_at = CASE WHEN $8::boolean THEN EXCLUDED.last_seen_at ELSE line_games.main_seen_at END`,
      [book, gameId, teamsKey, gameName, pageUrl, startTime, at, hasMain]
    );

    if (fd || (book === "fanduel" && confirmShrink && !hasMain && prev?.fd_state)) {
      await client.query("UPDATE line_games SET fd_state=$3 WHERE book=$1 AND game_id=$2",[book,gameId,fd?.state ?? null]);
    }
    const pending = book==="fanduel" && hasMain && !fd?.incomplete
      ? switchingPlayers(rows, existing, quick, prev?.pending_sides) : new Set();
    if (pending.size) {
      // Do not refresh the old price or fabricate a withdrawal in history.
      // The previous row is excluded by the complete-page timestamp.
      rows = rows.filter(r=>r.market!=="points" || !pending.has(r.playerKey));
      await client.query("UPDATE line_games SET pending_sides=$3,pending_since=$4 WHERE book=$1 AND game_id=$2",
        [book,gameId,[...pending],at]);
    }
    const seen = new Map(rows.map((r) => [keyOf(r), r]));
    const present = new Set(sections);

    const inserts = [];
    const updates = [];
    const history = [];
    for (const [k, r] of seen) {
      const old = existing.get(k);
      if (!old) {
        inserts.push(r);
        history.push({ ...r, event: "new" });
      } else if (old.gone_at || old.suspended_at || old.odds !== r.odds) {
        updates.push(r);
        history.push({ ...r, event: old.suspended_at ? "resumed" : old.gone_at ? "back" : "change" });
      }
    }
    const gone = [], paused = [];
    for (const [k, old] of existing) {
      if (old.gone_at || seen.has(k)) continue;
      const disabled = locked.has([old.section,old.player_key,old.side].join("|"));
      if (disabled) {
        if (old.suspended_at) continue;
        paused.push(old);
      } else {
        if (!present.has(old.section) || (old.market==="points" && pending.has(old.player_key))) continue;
        gone.push(old);
        // A new line after a pause retires the old one without a second
        // negative history event for a price already out of the market.
        if (old.suspended_at) continue;
      }
      history.push({ playerKey: old.player_key, market: old.market, side: old.side, line: old.line,
        source: old.source, odds: null, event: disabled ? "suspended" : "gone" });
    }

    const cols = (list, ...fields) => fields.map((f) => list.map((r) => r[f]));
    if (inserts.length) {
      await client.query(
        `INSERT INTO line_odds (book, game_id, player_key, market, side, line, source, section, player_name, odds,
                                first_seen_at, last_seen_at, changed_at)
         SELECT $1, $2, u.player_key, u.market, u.side, u.line, u.source, u.section, u.player_name, u.odds, $3, $3, $3
         FROM unnest($4::text[], $5::text[], $6::text[], $7::float8[], $8::text[], $9::text[], $10::text[], $11::float8[])
           AS u(player_key, market, side, line, source, section, player_name, odds)`,
        [book, gameId, at, ...cols(inserts, "playerKey", "market", "side", "line", "source", "section", "playerName", "odds")]
      );
    }
    if (updates.length) {
      await client.query(
        `UPDATE line_odds o SET odds = u.odds, player_name = u.player_name, section = u.section,
                                gone_at = NULL, suspended_at = NULL, last_seen_at = $3, changed_at = $3
         FROM unnest($4::text[], $5::text[], $6::text[], $7::float8[], $8::text[], $9::text[], $10::text[], $11::float8[])
           AS u(player_key, market, side, line, source, section, player_name, odds)
         WHERE o.book = $1 AND o.game_id = $2 AND o.player_key = u.player_key AND o.market = u.market
           AND o.side = u.side AND o.line = u.line AND o.source = u.source`,
        [book, gameId, at, ...cols(updates, "playerKey", "market", "side", "line", "source", "section", "playerName", "odds")]
      );
    }
    for (const batch of [paused,gone]) {
      if (!batch.length) continue;
      const change = batch === paused ? "suspended_at = $3" : "gone_at = $3, suspended_at = NULL";
      await client.query(
        `UPDATE line_odds o SET ${change}
         FROM unnest($4::text[], $5::text[], $6::text[], $7::float8[], $8::text[]) AS u(player_key, market, side, line, source)
         WHERE o.book = $1 AND o.game_id = $2 AND o.player_key = u.player_key AND o.market = u.market
           AND o.side = u.side AND o.line = u.line AND o.source = u.source AND o.gone_at IS NULL`,
        [book, gameId, at, ...cols(batch, "player_key", "market", "side", "line", "source")]
      );
    }
    if (present.size) {
      await client.query(
        "UPDATE line_odds SET last_seen_at = $3 WHERE book = $1 AND game_id = $2 AND gone_at IS NULL AND suspended_at IS NULL AND section = ANY($4::text[]) AND NOT (market='points' AND player_key=ANY($5::text[]))",
        [book, gameId, at, [...present], [...pending]]
      );
    }
    if (history.length) {
      await client.query(
        `INSERT INTO line_odds_history (book, game_id, player_key, market, side, line, source, odds, event, at)
         SELECT $1, $2, u.player_key, u.market, u.side, u.line, u.source, u.odds, u.event, $3
         FROM unnest($4::text[], $5::text[], $6::text[], $7::float8[], $8::text[], $9::float8[], $10::text[])
           AS u(player_key, market, side, line, source, odds, event)`,
        [book, gameId, at, ...cols(history, "playerKey", "market", "side", "line", "source", "odds", "event")]
      );
    }

    // Main line history: a row when a player's main line is first seen and whenever the line changes.
    const mains = new Map();
    for (const r of rows) {
      if (r.source !== "main" || r.market !== "points") continue;
      const m = mains.get(r.playerKey) ?? { playerKey: r.playerKey, playerName: r.playerName, line: r.line, over: null, under: null };
      if (r.side === "over") m.line = r.line;
      m[r.side] = r.odds;
      mains.set(r.playerKey, m);
    }
    const newMain = [];
    const priceChanges = [];
    if (mains.size) {
      const last = new Map(
        (
          await client.query(
            `SELECT DISTINCT ON (player_key) player_key, line FROM line_mainline_history
             WHERE book = $1 AND game_id = $2 AND market = 'points' ORDER BY player_key, at DESC, id DESC`,
            [book, gameId]
          )
        ).rows.map((r) => [r.player_key, r.line])
      );
      const watched = Boolean(prev?.main_seen_at) && at - prev.main_seen_at <= OPENING_WINDOW_MS;
      for (const m of mains.values()) {
        if (!last.has(m.playerKey)) newMain.push({ ...m, opening: watched });
        else if (last.get(m.playerKey) !== m.line) newMain.push({ ...m, previous: last.get(m.playerKey), opening: false });
        else {
          const old = side => existing.get([m.playerKey,"points",side,m.line,"main"].join("|"));
          const over = old("over"), under = old("under");
          if ((m.over != null && over?.odds !== m.over) || (m.under != null && under?.odds !== m.under)) {
            priceChanges.push({ ...m, oldOver:over?.odds, oldUnder:under?.odds });
          }
        }
      }
    }
    if (newMain.length) {
      await client.query(
        `INSERT INTO line_mainline_history (book, game_id, player_key, market, player_name, line, over_odds, under_odds, is_opening, at)
         SELECT $1, $2, u.player_key, 'points', u.player_name, u.line, u.over_odds, u.under_odds, u.is_opening, $3
         FROM unnest($4::text[], $5::text[], $6::float8[], $7::float8[], $8::float8[], $9::boolean[])
           AS u(player_key, player_name, line, over_odds, under_odds, is_opening)`,
        [book, gameId, at, ...cols(newMain, "playerKey", "playerName", "line", "over", "under", "opening")]
      );
    }

    await client.query("COMMIT");
    if (fd?.incomplete) {
      savedPages.emit("saved", { book, gameId, at, newMain:[], changed:paused.length > 0 });
      return { skipped:"Incomplete FanDuel roster; waiting for a full scan", incomplete:fd.incomplete };
    }
    // Preserve successive price changes for fixed-line history even if the
    // next commit overtakes the independent study reader.
    savedPages.emit("paper",{book,gameId,at,rows:history.length ? rows : []});
    if (auxiliary) {
      return { inserted:inserts.length,changed:updates.length,gone:gone.length,mainlineChanges:0 };
    }
    // Phase 2 listeners run after commit and never block or roll back Phase 1.
    const marketChanges = book==="fanduel" ? history.filter(r=>r.source!=="main" && !["suspended","resumed"].includes(r.event) && !["rebounds","assists","pra"].includes(r.market))
      .map(r=>({playerKey:r.playerKey,playerName:r.playerName ?? existing.get(keyOf(r))?.player_name,
        source:r.source,market:r.market,line:r.line,side:r.side,odds:r.odds,event:r.event,old:existing.get(keyOf(r))?.odds})) : [];
    savedPages.emit("saved", { book, gameId, teamsKey, gameName, pageUrl, at, live, newMain, priceChanges, marketChanges, changed: history.length > 0 });
    return { inserted: inserts.length, changed: updates.length, gone: gone.length, mainlineChanges: newMain.length, ...(pending.size && {pending:[...pending]}), ...(held.length && {held}) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Games from a book's game list (name, start time, address). Does not touch last_seen_at, which only a
 * game page with prices may move (see activeLines).
 */
export async function saveGames(book, games, at) {
  await ensureLineSchema();
  for (const g of games) {
    await pool.query(
      `INSERT INTO line_games (book, game_id, teams_key, game_name, page_url, start_time, first_seen_at, last_seen_at, listed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $7)
       ON CONFLICT (book, game_id) DO UPDATE SET teams_key = EXCLUDED.teams_key, game_name = EXCLUDED.game_name,
         page_url = EXCLUDED.page_url, start_time = COALESCE(EXCLUDED.start_time, line_games.start_time),
         listed_at = EXCLUDED.listed_at WHERE line_games.listed_at IS NULL OR line_games.listed_at <= EXCLUDED.listed_at`,
      [book, g.gameId, g.teamsKey, g.gameName, g.url, g.startTime, at]
    );
  }
}

export async function getGame(book, gameId) {
  await ensureLineSchema();
  return (await pool.query("SELECT * FROM line_games WHERE book = $1 AND game_id = $2", [book, gameId])).rows[0] ?? null;
}

// ---- reads for the page -------------------------------------------------------------------------

// A line is active when it was on the latest complete page of its game (one with the main-line market;
// a page where the markets did not load does not count) and that page is at most 10 minutes old.
export const activeLineSql = (o, g) => `${o}.gone_at IS NULL AND ${o}.suspended_at IS NULL AND ${o}.last_seen_at > NOW() - INTERVAL '10 minutes'
  AND ${o}.last_seen_at >= COALESCE(${g}.main_seen_at, ${g}.last_seen_at)`;

export async function activeLines() {
  await ensureLineSchema();
  const { rows } = await pool.query(
    `SELECT o.book, o.game_id, o.player_key, o.player_name, o.market, o.side, o.line, o.source, o.odds,
            o.changed_at, o.last_seen_at, g.teams_key, g.game_name, g.start_time, g.page_url,
            s.scheduled, s.pre_until, s.live_at
     FROM line_odds o JOIN line_games g ON g.book = o.book AND g.game_id = o.game_id
     LEFT JOIN line_scans s ON s.book=g.book AND s.game_id=g.game_id
     WHERE ${activeLineSql("o", "g")} AND s.live_at IS NULL AND o.market NOT IN ('rebounds','assists','pra')`
  );
  return rows;
}

/**
 * Start times by teams key. FanDuel's page has no reliable start time; Stake's API (already polled by this
 * server) has the exact one, and a comparison book may send its own.
 */
export async function stakeStartTimes(teamsKeys) {
  if (!teamsKeys.length) return new Map();
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (name) name, start_time FROM match_website_infos
     WHERE url LIKE 'https://stake.com/%' AND name = ANY($1::text[]) AND start_time > NOW() - INTERVAL '6 hours'
     ORDER BY name, start_time`,
    [teamsKeys]
  );
  return new Map(rows.map((r) => [r.name, r.start_time]));
}

// The history screen also includes past games. Comparisons use the active Tipico fixture instead.
export async function startTimes(teamsKeys) {
  const out = await stakeStartTimes(teamsKeys);
  if (!teamsKeys.length) return out;
  const own = await pool.query(
    "SELECT teams_key, MIN(start_time) AS start_time FROM line_games WHERE teams_key = ANY($1::text[]) AND start_time IS NOT NULL GROUP BY 1",
    [teamsKeys]
  );
  for (const r of own.rows) if (!out.has(r.teams_key)) out.set(r.teams_key, r.start_time);
  return out;
}

/** Opening (or first recorded) line, current line and number of changes per FanDuel game and player. */
export async function mainlineSummary(book, gameIds) {
  if (!gameIds.length) return new Map();
  const { rows } = await pool.query(
    `SELECT game_id, player_key,
            (ARRAY_AGG(line ORDER BY at, id))[1] AS first_line,
            (ARRAY_AGG(at ORDER BY at, id))[1] AS first_at,
            BOOL_OR(is_opening) AS opening_captured,
            (ARRAY_AGG(line ORDER BY at DESC, id DESC))[1] AS current_line,
            COUNT(*)::int AS entries,
            MAX(at) AS last_change_at
     FROM line_mainline_history WHERE book = $1 AND market = 'points' AND game_id = ANY($2::text[])
     GROUP BY 1, 2`,
    [book, gameIds]
  );
  return new Map(rows.map((r) => [`${r.game_id}|${r.player_key}`, r]));
}

export async function mainlineHistory(book, gameId, playerKey) {
  await ensureLineSchema();
  const { rows } = await pool.query(
    `SELECT h.player_name,h.line,h.over_odds,h.under_odds,h.is_opening,h.at FROM line_mainline_history h
     LEFT JOIN line_scans s USING(book,game_id)
     WHERE book=$1 AND game_id=$2 AND player_key=$3 AND market='points'
       AND (s.live_at IS NULL OR h.at<s.live_at) ORDER BY h.at,h.id`,
    [book, gameId, playerKey]
  );
  return rows;
}

/** FanDuel games seen in the last 2 days, with every player that has a main line. */
export async function recentMainlines(book) {
  await ensureLineSchema();
  const { rows } = await pool.query(
    `SELECT g.game_id, g.teams_key, g.game_name, g.last_seen_at, h.player_key, max(coalesce(g.start_time,s.scheduled)) AS fixture_start,
            (ARRAY_AGG(h.player_name ORDER BY h.at DESC, h.id DESC))[1] AS player_name,
            (ARRAY_AGG(h.line ORDER BY h.at, h.id))[1] AS first_line,
            (ARRAY_AGG(h.at ORDER BY h.at, h.id))[1] AS first_at,
            BOOL_OR(h.is_opening) AS opening_captured,
            (ARRAY_AGG(h.line ORDER BY h.at DESC, h.id DESC))[1] AS current_line,
            COUNT(*)::int AS entries,
            MAX(h.at) AS last_change_at
     FROM line_games g JOIN line_mainline_history h ON h.book = g.book AND h.game_id = g.game_id AND h.market = 'points'
     LEFT JOIN line_scans s ON s.game_id=g.game_id AND s.book=g.book
     WHERE g.book = $1 AND g.last_seen_at > NOW() - INTERVAL '2 days' AND (s.live_at IS NULL OR h.at<s.live_at)
     GROUP BY g.game_id, g.teams_key, g.game_name, g.last_seen_at, h.player_key`,
    [book]
  );
  return rows;
}

export async function bookStatus() {
  await ensureLineSchema();
  const { rows } = await pool.query(
    `SELECT g.book,
            COUNT(*) FILTER (WHERE g.main_seen_at>now()-interval '10 minutes' AND s.live_at IS NULL
              AND (coalesce(g.start_time,s.scheduled) IS NULL OR greatest(g.start_time,s.scheduled,s.pre_until)>now()))::int AS games_now,
            MAX(g.last_seen_at) AS last_page_at,
            (SELECT MAX(p.last_seen_at) FROM line_odds p WHERE p.book = g.book AND p.market = 'points' AND p.source = 'main') AS last_price_at,
            (SELECT COUNT(*)::int FROM line_odds o JOIN line_games g2 ON g2.book = o.book AND g2.game_id = o.game_id
               LEFT JOIN line_scans s2 ON s2.book=g2.book AND s2.game_id=g2.game_id
               WHERE o.book = g.book AND o.market = 'points' AND o.source = 'main' AND ${activeLineSql("o", "g2")}
                 AND s2.live_at IS NULL AND (coalesce(g2.start_time,s2.scheduled) IS NULL OR greatest(g2.start_time,s2.scheduled,s2.pre_until)>now())) AS lines_now
     FROM line_games g LEFT JOIN line_scans s USING(book,game_id) GROUP BY g.book`
  );
  return rows;
}
