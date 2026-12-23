import { EventEmitter } from "node:events";
import { pool } from "../../common/db/pool.js";
import { logger } from "../../common/lib/logger.js";
import { activeLines, ensureLineSchema, savedPages } from "../../common/lines/store.js";
import { bookUrl, fairOdds, project } from "./compare.js";
import { pushKeys } from "./notify.js";
import { schema } from "./schema.js";

const fail = error => logger.error("Phase 2 monitor", { error: error.message });
const passed = date => date && +new Date(date) <= Date.now();
const prices = r => [r.fdOdds, r.tpOdds, r.model?.fair];
const lines = r => [r.fdLine, r.tpLine, r.reference];
const differs = (a,b,select) => JSON.stringify(select(a)) !== JSON.stringify(select(b));

// Use the exact FanDuel fixture first. The legacy importer substitutes NOW()
// when no kickoff exists; never treat that timestamp as an actual start.
async function schedules() {
  await pool.query(`
    INSERT INTO p2_games(game_id, monitored, starts)
    SELECT g.game_id, g.last_seen_at > now()-interval '10 minutes', COALESCE(g.start_time,
      (SELECT m.start_time FROM match_website_infos m WHERE m.url=g.page_url AND m.start_time IS NOT NULL
        AND (m.timestamp IS NULL OR abs(extract(epoch FROM m.start_time - m.timestamp)) > 2)
        LIMIT 1),
      (SELECT min(m.start_time) FROM match_website_infos m WHERE m.name=g.teams_key AND m.url LIKE 'https://stake.com/%'
        AND (m.timestamp IS NULL OR abs(extract(epoch FROM m.start_time - m.timestamp)) > 2)
        AND m.start_time > g.first_seen_at - interval '6 hours' AND m.start_time < g.first_seen_at + interval '10 days'),
      (SELECT t.start_time FROM line_games t WHERE t.book='tipico' AND t.teams_key=g.teams_key
        AND t.start_time BETWEEN g.first_seen_at - interval '6 hours' AND g.first_seen_at + interval '10 days'
        ORDER BY abs(extract(epoch FROM t.start_time - g.last_seen_at)) LIMIT 1))
    FROM line_games g LEFT JOIN p2_games p ON p.game_id=g.game_id
    WHERE g.book='fanduel' AND (p.game_id IS NULL OR g.last_seen_at > now()-interval '10 minutes')
    ON CONFLICT(game_id) DO UPDATE SET starts=coalesce(excluded.starts,p2_games.starts),
      monitored=p2_games.monitored OR excluded.monitored
      WHERE ((excluded.starts IS NOT NULL AND p2_games.starts IS DISTINCT FROM excluded.starts)
        OR (excluded.monitored AND NOT p2_games.monitored))
      AND p2_games.live_at IS NULL AND (p2_games.starts IS NULL OR p2_games.starts > now())`);
  return new Map((await pool.query(`SELECT g.game_id,g.teams_key,p.starts,p.live_at FROM line_games g
    JOIN p2_games p ON g.game_id=p.game_id WHERE g.book='fanduel' AND g.last_seen_at > now()-interval '10 minutes'`))
    .rows.map(g => [g.game_id, g]));
}

// The Phase 1 ledger stays untouched. This view cuts it at the earlier of
// scheduled tip-off and the observed in-play marker, including archived games.
export const ledger = `SELECT h.*,g.game_name,g.page_url,p.starts,p.live_at,
  lag(h.line) OVER (PARTITION BY h.game_id,h.player_key ORDER BY h.at,h.id) AS previous
  FROM line_mainline_history h JOIN p2_games p USING(game_id)
  JOIN line_games g ON g.game_id=h.game_id AND g.book=h.book
  WHERE h.book='fanduel' AND h.market='points' AND (p.live_at IS NULL OR h.at<p.live_at)
    AND (p.starts IS NULL OR h.at<p.starts)
    AND (p.starts IS NOT NULL OR p.live_at IS NOT NULL OR p.monitored)`;

export function movement(row) {
  return { key: "move:" + row.id, game: row.game_name, player: row.player_name, playerKey: row.player_key,
    fdGame: row.game_id, fdLine: row.line, previous: row.previous, lineDiff: row.previous == null ? null : row.line - row.previous,
    over: row.over_odds, under: row.under_odds, changedAt: row.at, start: row.starts, fdUrl: bookUrl(row) };
}

export class Monitor {
  changes = new EventEmitter();
  games = new Map();
  pendingLive = new Set();
  queue = Promise.resolve();
  confirmed = false;
  ready = false;

  constructor(notify) {
    this.notify = notify;
    this.changes.setMaxListeners(0);
  }

  async start() {
    await ensureLineSchema();
    await pool.query(schema);
    this.keys = await pushKeys();
    this.confirmed = (await pool.query("SELECT value FROM p2_config WHERE key='settlement'")).rows[0]?.value === true;
    await this.refresh(true);
    this.ready = true;
    savedPages.on("saved", this.saved);
    savedPages.on("live", this.live);
    this.timer = setInterval(() => this.schedule(() => this.refresh()), 15000);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    savedPages.off("saved", this.saved);
    savedPages.off("live", this.live);
    this.ready = false;
    return this.queue;
  }

  schedule(task) {
    this.queue = this.queue.then(task).catch(fail);
    return this.queue;
  }

  live = ({ gameId, at }) => {
    if (this.pendingLive.has(gameId) || this.games.get(gameId)?.live_at) return;
    this.pendingLive.add(gameId);
    return this.schedule(async () => {
      await pool.query(`INSERT INTO p2_games(game_id,live_at) VALUES ($1,$2)
        ON CONFLICT(game_id) DO UPDATE SET live_at=least(excluded.live_at,p2_games.live_at)`, [gameId, at]);
      this.pendingLive.delete(gameId);
      await this.refresh();
    });
  };

  send(event) {
    if (this.closed(event.row)) return;
    Promise.resolve(this.notify(event, this.keys)).catch(fail);
  }

  closed(row) {
    const game = this.games.get(row.fdGame);
    if (this.expiry?.has(row.key)) row.expires = this.expiry.get(row.key);
    return this.pendingLive.has(row.fdGame) || game?.live_at || passed(game?.starts) || passed(row.start) || row.expires <= Date.now();
  }

  saved = page => {
    if (page.live) {
      if (!this.pendingLive.has(page.gameId) && !this.games.get(page.gameId)?.live_at) this.live(page);
      return;
    }
    // Every committed move has its own previous/new pair. Do not sample the
    // latest comparison table: A -> B -> A may happen between two refreshes.
    if (page.book === "fanduel" && page.newMain.some(m => m.previous != null)) {
      this.moves(page).catch(fail);
    }
    if (page.changed) this.schedule(() => this.refresh());
  };

  async moves(page) {
    let game = this.games.get(page.gameId);
    if (!game) game = (await schedules()).get(page.gameId);
    if (!game || game.live_at || passed(game.starts) || this.pendingLive.has(page.gameId)) return;
    for (const m of page.newMain) {
      if (m.previous == null) continue;
      const row = { game: page.gameName, player: m.playerName, playerKey: m.playerKey, fdGame: page.gameId,
        fdUrl: bookUrl({ book: page.book, page_url: page.pageUrl }), previous: m.previous,
        fdLine: m.line, over: m.over, under: m.under, start: game.starts, lineDiff: m.line - m.previous };
      this.send({ type: "movement", at: page.at, row });
    }
    this.changes.emit("change");
  }

  async refresh(initial = false) {
    this.games = await schedules();
    const closedTeams = new Set([...this.games.values()].filter(g => g.live_at || passed(g.starts)).map(g => g.teams_key));
    const active = (await activeLines()).filter(row => {
      if (row.book === "fanduel") {
        const game = this.games.get(row.game_id);
        row.start_time = game?.starts ?? row.start_time;
        return game && !game.live_at && !this.pendingLive.has(row.game_id) && !passed(row.start_time);
      }
      return row.book === "tipico" && !passed(row.start_time) && (!closedTeams.has(row.teams_key) ||
        [...this.games.values()].some(g => g.teams_key === row.teams_key && !g.live_at && !passed(g.starts)));
    });
    const rows = project(active, this.confirmed);
    this.expiry = new Map(rows.map(r => [r.key,r.expires]));
    await this.save(rows, active, initial);
  }

  async save(rows, active, initial) {
    const at = new Date();
    const current = new Map(rows.map(r => [r.key, r]));
    const old = new Map((await pool.query("SELECT * FROM p2_results WHERE active OR key=ANY($1::text[])", [[...current.keys()]]))
      .rows.map(r => [r.key, r]));
    const missing = [...old.keys()].filter(key => !current.has(key));
    const events = [], writes = [], predictions = [], restore = [];
    for (const row of current.values()) {
      const prev = old.get(row.key), prior = prev?.data;
      const line = prior && differs(row, prior, lines);
      const odds = prior && differs(row, prior, prices);
      const changed = line || odds;
      const fresh = !prev?.active || (!prior.relevant && row.relevant);
      const update = changed || fresh;
      const actualAlt = row.kind === "alt" && !row.model && (fresh || prior?.model);
      if (changed) restore.push(row.key);
      if (row.relevant && update && !initial) {
        if (actualAlt) events.push({ type: "alt", row, at });
        else if (fresh) events.push({ type: "new", row, at });
        else {
          if (line) events.push({ type: "line", row, at });
          if (odds) events.push({ type: "odds", row, at });
        }
      }
      if (row.model && update) predictions.push(row);
      if (update || prior?.model?.samples !== row.model?.samples || prior?.model?.low !== row.model?.low ||
          prior?.model?.high !== row.model?.high ||
          prior?.ev !== row.ev || +new Date(prior?.start) !== +new Date(row.start) ||
          prior?.fdUrl !== row.fdUrl || prior?.tpUrl !== row.tpUrl) {
        writes.push({ key: row.key, data: row, changed: update ? at : prev.changed_at,
          available: fresh ? at : prev.available_at });
      }
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (missing.length) await client.query("UPDATE p2_results SET active=false WHERE key=ANY($1::text[])", [missing]);
      if (writes.length) await client.query(`
        INSERT INTO p2_results(key,data,first_at,changed_at,available_at,active)
        SELECT key,data,$2,changed,available,true FROM jsonb_to_recordset($1)
          AS a(key text,data jsonb,changed timestamptz,available timestamptz)
        ON CONFLICT(key) DO UPDATE SET data=excluded.data, changed_at=excluded.changed_at,
          available_at=excluded.available_at, active=true`, [JSON.stringify(writes), at]);
      if (restore.length) {
        const restored = await client.query("DELETE FROM p2_hidden WHERE key=ANY($1::text[]) RETURNING *", [restore]);
        for (const { key, account } of restored.rows) events.push({ type: "restored", account, row: current.get(key), at });
      }
      if (predictions.length) await client.query(`INSERT INTO p2_estimates(key,prediction,predicted_at)
        SELECT v->>'key',v,$2 FROM jsonb_array_elements($1) AS v`, [JSON.stringify(predictions), at]);
      // Score a forecast even if Tipico has withdrawn its price in the meantime.
      const quotes = active.filter(r => r.book === "fanduel" && r.source === "alt" && r.market === "points")
        .map(r => ({ ...r, fair: fairOdds(r.odds) }));
      if (quotes.length) await client.query(`UPDATE p2_estimates p SET actual_odds=q.odds,actual_fair=q.fair,resolved_at=$2
        FROM jsonb_to_recordset($1) AS q(game_id text,player_key text,side text,line float8,odds float8,fair float8)
        WHERE p.resolved_at IS NULL AND p.prediction->>'fdGame'=q.game_id AND p.prediction->>'playerKey'=q.player_key
          AND p.prediction->>'side'=q.side AND (p.prediction->>'fdLine')::float8=q.line`, [JSON.stringify(quotes), at]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
    for (const event of events) this.send(event);
    if (missing.length || writes.some(w => w.changed === at) || events.length) this.changes.emit("change");
  }
}
