import { EventEmitter } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { pool } from "../../common/db/pool.js";
import { logger } from "../../common/lib/logger.js";
import { activeLines, ensureLineSchema, savedPages } from "../../common/lines/store.js";
import { bookUrl, project } from "./compare.js";
import { favoriteTransitions } from "./personal.js";
import { marketId, selectionLabel } from "../../../../shared/markets.mjs";
import { pushKeys } from "./notify.js";
import { schema } from "./schema.js";

const fail = error => logger.error("Phase 2 monitor", { error: error.message });
const passed = date => date && +new Date(date) <= Date.now();
const prices = r => [r.fdOdds, r.tpOdds, r.model?.fair];
const valueInputs = r => [r.kind,r.fdOdds,r.tpOdds,r.alreadyFair,r.inputs];
const valueSettleMs = 1000;
const lines = r => [r.fdLine, r.tpLine, r.reference];
// PostgreSQL JSONB can reorder object keys without changing the quote.
const differs = (a,b,select) => !isDeepStrictEqual(select(a),select(b));

// Use the exact FanDuel fixture first. The legacy importer substitutes NOW()
// when no kickoff exists; never treat that timestamp as an actual start.
async function schedules() {
  await pool.query(`
    INSERT INTO p2_games(game_id, monitored, starts,pre_until,live_at)
    SELECT g.game_id, g.last_seen_at > now()-interval '10 minutes', COALESCE(g.start_time,s.scheduled,
      (SELECT m.start_time FROM match_website_infos m WHERE m.url=g.page_url AND m.start_time IS NOT NULL
        AND (m.timestamp IS NULL OR abs(extract(epoch FROM m.start_time - m.timestamp)) > 2)
        LIMIT 1),
      (SELECT min(m.start_time) FROM match_website_infos m WHERE m.name=g.teams_key AND m.url LIKE 'https://stake.com/%'
        AND (m.timestamp IS NULL OR abs(extract(epoch FROM m.start_time - m.timestamp)) > 2)
        AND m.start_time > g.first_seen_at - interval '6 hours' AND m.start_time < g.first_seen_at + interval '10 days'),
      (SELECT t.start_time FROM line_games t WHERE t.book='tipico' AND t.teams_key=g.teams_key
        AND t.start_time BETWEEN g.first_seen_at - interval '6 hours' AND g.first_seen_at + interval '10 days'
        ORDER BY abs(extract(epoch FROM t.start_time - g.last_seen_at)) LIMIT 1)),s.pre_until,s.live_at
    FROM line_games g LEFT JOIN line_scans s USING(book,game_id) LEFT JOIN p2_games p ON p.game_id=g.game_id
    WHERE g.book='fanduel' AND (p.game_id IS NULL OR g.last_seen_at > now()-interval '10 minutes')
    ON CONFLICT(game_id) DO UPDATE SET starts=coalesce(excluded.starts,p2_games.starts),
      pre_until=excluded.pre_until,live_at=coalesce(p2_games.live_at,excluded.live_at),
      monitored=p2_games.monitored OR excluded.monitored
      WHERE ((excluded.starts IS NOT NULL AND p2_games.starts IS DISTINCT FROM excluded.starts)
        OR (excluded.monitored AND NOT p2_games.monitored)
        OR excluded.live_at IS NOT NULL OR excluded.pre_until IS DISTINCT FROM p2_games.pre_until)
      AND p2_games.live_at IS NULL AND (p2_games.starts IS NULL OR p2_games.starts > now() OR excluded.pre_until>now() OR excluded.live_at IS NOT NULL)`);
  return new Map((await pool.query(`SELECT g.game_id,g.teams_key,g.game_name,g.fd_state,(p.starts<=now() AND p.pre_until>now()) AS delayed,CASE WHEN p.starts<=now() AND p.pre_until>now() THEN p.pre_until ELSE p.starts END AS starts,p.live_at FROM line_games g
    JOIN p2_games p ON g.game_id=p.game_id WHERE g.book='fanduel' AND g.last_seen_at > now()-interval '10 minutes'`))
    .rows.map(g => [g.game_id, g]));
}

// A positive pre-game observation can extend a delayed game, but a live
// marker always wins. The immutable historical records remain available.
export const openingWindow = " WINDOW opening AS (PARTITION BY h.game_id,h.player_key ORDER BY h.at,h.id)";
export const ledger = `SELECT h.*,g.game_name,g.page_url,p.pre_until,CASE WHEN p.starts<=now() AND p.pre_until>now() THEN p.pre_until ELSE p.starts END AS starts,p.live_at,
  first_value(h.line) OVER opening AS opening_line, first_value(h.at) OVER opening AS opening_at,
  first_value(h.is_opening) OVER opening AS opening_known, first_value(h.over_odds) OVER opening AS opening_over,
  first_value(h.under_odds) OVER opening AS opening_under,
  lag(h.line) OVER (PARTITION BY h.game_id,h.player_key ORDER BY h.at,h.id) AS previous
  FROM line_mainline_history h JOIN p2_games p USING(game_id)
  JOIN line_games g ON g.game_id=h.game_id AND g.book=h.book
  WHERE h.book='fanduel' AND h.market='points' AND (p.live_at IS NULL OR h.at<p.live_at)
    AND (p.starts IS NULL OR h.at<greatest(p.starts,p.pre_until))
    AND (p.starts IS NOT NULL OR p.live_at IS NOT NULL OR p.monitored)`;

export function movement(row) {
  return { key: "move:" + row.id, game: row.game_name, player: row.player_name, playerKey: row.player_key,
    fdGame: row.game_id, fdLine: row.line, previous: row.previous, lineDiff: row.previous == null ? null : row.line - row.previous,
    over: row.over_odds, under: row.under_odds, changedAt: row.at,
    opening: row.opening_line, openingAt:row.opening_at, openingKnown:row.opening_known,
    openingOver:row.opening_over, openingUnder:row.opening_under, start: row.starts, fdUrl: bookUrl(row) };
}

export class Monitor {
  changes = new EventEmitter();
  games = new Map();
  pendingLive = new Set();
  valueTimers = new Set();
  tipicoDisplay = new Map();
  queue = Promise.resolve();
  confirmed = false;
  ready = false;

  constructor(notify, notifyValues) {
    this.notifyValues = notifyValues;
    this.valueQuotes = new Map();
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
    for (const timer of this.valueTimers) clearTimeout(timer);
    this.valueTimers.clear();
    this.valueQuotes.clear();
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
    // Enrich FanDuel-only notices from a recent, already matched fixture.
    // Keep these fields out of the pricing and recipient selection logic.
    if (!event.row.kind && !event.row.status) {
      const tp=this.tipicoDisplay.get(event.row.fdGame+':'+event.row.playerKey);
      if(tp && tp.expires>Date.now() && tp.seen<=+event.at)
        event={...event,row:{...event.row,tipicoDisplay:tp}};
    }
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
    if (page.book === "fanduel" && (page.newMain.length || page.priceChanges?.length || page.marketChanges?.length)) {
      this.schedule(() => this.moves(page));
    }
    // A new complete page may retire an entire ALT section even if the
    // remaining main prices are unchanged.
    // Even an unchanged Tipico snapshot may restore an expired price.
    if (page.changed || page.book==="fanduel" || this.notifyValues) this.schedule(() => this.refresh());
  };

  async moves(page) {
    let game = this.games.get(page.gameId);
    if (!game || passed(game.starts)) {
      this.games=await schedules();
      game=this.games.get(page.gameId);
    }
    if (!game || game.live_at || passed(game.starts) || this.pendingLive.has(page.gameId)) return;
    for (const m of page.newMain) {
      const row = { game: page.gameName, player: m.playerName, playerKey: m.playerKey, fdGame: page.gameId,
        fdUrl: bookUrl({ book: page.book, page_url: page.pageUrl }), previous: m.previous,
        fdLine: m.line, over: m.over, under: m.under, start: game.starts, lineDiff: m.previous == null ? null : m.line - m.previous, openingKnown:m.opening };
      this.send({ type: m.previous==null ? "publication" : "movement", at: page.at, row });
    }
    for (const m of page.priceChanges ?? []) {
      this.send({type:"fdodds",at:page.at,row:{game:page.gameName,fdGame:page.gameId,player:m.playerName,
        playerKey:m.playerKey,fdUrl:bookUrl({book:page.book,page_url:page.pageUrl}),start:game.starts,
        fdLine:m.line,over:m.over,under:m.under,oldOver:m.oldOver,oldUnder:m.oldUnder}});
    }
    if (page.marketChanges?.length) {
      const {rows}=await pool.query("SELECT DISTINCT player_key FROM p2_watch WHERE alerts AND markets && '{alt,milestone,double_double,triple_double}'::text[]");
      const observed=new Set(rows.map(r=>r.player_key));
      for (const [playerKey,list] of Map.groupBy(page.marketChanges,m=>m.playerKey)) {
        if (!observed.has(playerKey)) continue;
        const details=list.map(m=>({kind:marketId(m),name:selectionLabel(m),old:m.old,odds:m.odds}));
        this.send({type:"watchMarket",at:page.at,row:{game:page.gameName,fdGame:page.gameId,player:list[0].playerName,
          playerKey,fdUrl:bookUrl({book:page.book,page_url:page.pageUrl}),start:game.starts,details}});
      }
    }
    this.changes.emit("change");
  }

  async refresh(initial = false) {
    const previousGames = this.games;
    this.games = await schedules();
    const closedTeams = new Set([...this.games.values()].filter(g => g.live_at || passed(g.starts)).map(g => g.teams_key));
    const active = (await activeLines()).filter(row => {
      if (row.book === "fanduel") {
        const game = this.games.get(row.game_id);
        row.start_time = game?.starts ?? row.start_time;
        row.delayed = Boolean(game?.delayed);
        return game && !game.live_at && !this.pendingLive.has(row.game_id) && !passed(row.start_time);
      }
      return row.book === "tipico" && (!passed(row.start_time) || row.pre_until>new Date()) && (!closedTeams.has(row.teams_key) ||
        [...this.games.values()].some(g => g.teams_key === row.teams_key && !g.live_at && !passed(g.starts)));
    });
    const quotes = this.notifyValues ? new Map() : null;
    const rows = project(active, this.confirmed, quotes, this.games);
    this.expiry = new Map(rows.map(r => [r.key,r.expires]));
    this.tipicoDisplay.clear();
    for(const r of rows) {
      if(r.kind!=='main' || !r.compatible || !r.tpUrl || r.tpLine==null) continue;
      const key=r.fdGame+':'+r.playerKey;
      const info=this.tipicoDisplay.get(key)??{game:r.tpGame,url:r.tpUrl,line:r.tpLine,expires:r.expires,seen:r.tpSeen};
      info[r.side]=r.tpOdds;
      info.expires=Math.min(info.expires,r.expires);
      info.seen=Math.max(info.seen,r.tpSeen);
      this.tipicoDisplay.set(key,info);
    }
    // Stage only Telegram Value alerts. The board, history and device
    // notifications still see every committed observation immediately.
    if (quotes) this.observeValues(quotes, initial);
    await this.save(rows, active, initial, previousGames);
  }

  observeValues(quotes, initial) {
    if (!initial && !this.ready) return;
    const current = new Map(), batch = new Map();
    const at = new Date();
    // FanDuel can repaint milestones and MAIN in separate updates. Keep one
    // version per Tipico selection, even when its price source switches.
    // An unchanged scan refreshes expiry without restarting the quiet period.
    for (const [bet,row] of quotes) {
      const prior = this.valueQuotes.get(bet);
      const state = this.games.get(row.fdGame)?.fd_state;
      // An incomplete roster or a simultaneous group suspension is not a
      // second observation. Only release the newest version on confirmation.
      const waiting = !!state?.holding || state?.verify != null;
      if (!initial && prior && !differs(row,prior.row,valueInputs) && !(prior.waiting && !waiting)) {
        prior.row = row;
        current.set(bet,prior);
      } else {
        const version = {row,at,waiting};
        current.set(bet,version);
        if (!initial && !waiting) batch.set(bet,version);
      }
    }
    this.valueQuotes = current;
    if (!batch.size) return;
    // Share a timer for this observation, not a global cooldown. Drain any
    // refreshes already queued by the collectors before checking versions.
    const timer = setTimeout(() => {
      this.valueTimers.delete(timer);
      this.schedule(() => this.sendStableValues(batch));
    },valueSettleMs);
    timer.unref();
    this.valueTimers.add(timer);
  }

  sendStableValues(batch) {
    if (!this.ready || !this.notifyValues) return;
    // Identity also invalidates A -> B -> A and withdrawn/relisted quotes,
    // including while an earlier card is rendering or waiting for delivery.
    const expired = row => {
      const latest = this.valueQuotes.get(row.bet);
      const state = this.games.get(row.fdGame)?.fd_state;
      return !latest || latest !== batch.get(row.bet) || state?.holding || state?.verify != null || this.closed(latest.row);
    };
    const changes = [];
    for (const {row,at} of batch.values()) if (!expired(row)) changes.push({row,at});
    // Never hold the monitor's refresh queue open for a network request.
    if (changes.length) Promise.resolve(this.notifyValues(changes,expired)).catch(fail);
  }

  async save(rows, active, initial, previousGames) {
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
      const switched = prior && (Boolean(prior.superseded)!==row.superseded || prior.estimateKey!==row.estimateKey);
      const fresh = !prev?.active || (prior?.superseded && !row.superseded);
      const update = changed || fresh;
      const unchangedResume = prev && !prev.active && !changed &&
        previousGames?.get(row.fdGame)?.fd_state?.paused?.some(p => p.playerKey===row.playerKey && p.side===row.side);
      const actualAlt = row.kind === "alt" && !row.model && (fresh || prior?.model);
      if (changed && !initial) restore.push(row.key);
      if (row.fdGame && row.tpGame && !row.model && !row.estimateKey && !row.superseded &&
          (row.equal || row.relevant) && update && !initial && !unchangedResume) {
        const type = actualAlt ? "alt" : fresh ? "new" : line ? "line" : "odds";
        events.push({type,row,at,prior:prev?.active ? prior : null,also:line && odds ? ["odds"] : []});
      }
      const inputsChanged = row.model && prior && differs(row,prior,r=>r.inputs);
      if (row.model && update && !initial && !unchangedResume) {
        events.push({type:"forecast",row,at,prior:prev?.active ? prior : null,
          also:[...(line ? ["line"] : []),...(odds ? ["odds"] : [])]});
      }
      if (row.model && (update || inputsChanged)) predictions.push(row);
      if (update || inputsChanged || switched || prior?.verified !== row.verified || prior?.bet !== row.bet ||
          prior?.model?.samples !== row.model?.samples || prior?.model?.low !== row.model?.low ||
          prior?.model?.high !== row.model?.high ||
          prior?.ev !== row.ev || +new Date(prior?.start) !== +new Date(row.start) ||
          prior?.fdUrl !== row.fdUrl || prior?.tpUrl !== row.tpUrl) {
        writes.push({ key: row.key, data: row, changed: update ? at : prev.changed_at,
          available: fresh ? at : prev.available_at });
      }
    }
    if (!initial && (missing.length || writes.length)) {
      const prior=[...old.values()].filter(r=>r.active).map(r=>r.data);
      const transitions=favoriteTransitions(prior,rows,at);
      if (transitions.length) {
        const wanted=await pool.query("SELECT DISTINCT bet FROM p2_favorites WHERE alerts AND bet=ANY($1::text[])",[transitions.map(e=>e.row.bet)]);
        const subscribed=new Set(wanted.rows.map(r=>r.bet));
        events.push(...transitions.filter(e=>subscribed.has(e.row.bet)));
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
        if (!initial) for (const { key, account } of restored.rows) events.push({ type: "restored", account, row: current.get(key), at });
      }
      if (predictions.length) await client.query(`INSERT INTO p2_estimates(key,prediction,predicted_at)
        SELECT v->>'key',v,$2 FROM jsonb_array_elements($1) AS v`, [JSON.stringify(predictions), at]);
      // Score a forecast even if Tipico has withdrawn its price in the meantime.
      const quotes = active.filter(r => r.book === "fanduel" && r.source === "alt" && r.market === "points")
        .map(({game_id,player_key,side,line,odds})=>({game_id,player_key,side,line,odds}));
      if (quotes.length) await client.query(`UPDATE p2_estimates p SET actual_odds=q.odds,
          actual_fair=q.odds*(1+coalesce((p.prediction->>'margin')::float8,7)/100),resolved_at=$2
        FROM jsonb_to_recordset($1) AS q(game_id text,player_key text,side text,line float8,odds float8)
        WHERE p.resolved_at IS NULL AND p.predicted_at<$2 AND p.prediction->>'fdGame'=q.game_id AND p.prediction->>'playerKey'=q.player_key
          AND p.prediction->>'side'=q.side AND (p.prediction->>'fdLine')::float8=q.line`, [JSON.stringify(quotes), at]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
    for (const event of events) this.send(event);
    // A corrected kickoff must refresh open boards without resetting price
    // timestamps or generating a new-comparison/odds notification.
    if (missing.length || writes.length || events.length) this.changes.emit("change");
  }
}
