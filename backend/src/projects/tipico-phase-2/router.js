import express from "express";
import { canAccess, PHASE2 } from "../../../../shared/projects.mjs";
import { route } from "../../common/http.js";
import { pool } from "../../common/db/pool.js";
import { activeLineSql } from "../../common/lines/store.js";
import { ledger, movement } from "./monitor.js";
import { categories, destinations, message, telegram, validSubscription } from "./notify.js";
import { mobile, mountMedia } from "./media.js";

// Only published, pre-match, full-game points prices from the latest
// FanDuel snapshot. Keep main and alternate thresholds distinct.
async function playerPoints(gameId, playerKey) {
  const { rows } = await pool.query(
    `SELECT o.source, o.line,
            MAX(o.odds) FILTER (WHERE o.side='over') AS over,
            MAX(o.odds) FILTER (WHERE o.side='under') AS under,
            MAX(o.last_seen_at) AS "checkedAt"
     FROM line_odds o JOIN line_games g USING (book,game_id)
     JOIN p2_games p ON p.game_id=g.game_id
     WHERE o.book='fanduel' AND o.game_id=$1 AND o.player_key=$2
       AND o.market='points' AND o.source IN ('main','alt') AND o.side IN ('over','under')
       AND p.live_at IS NULL AND (p.starts IS NULL OR p.starts>NOW())
       AND ${activeLineSql("o", "g")}
     GROUP BY o.source,o.line ORDER BY o.source DESC,o.line`, [gameId,playerKey]);
  return rows;
}

export function phase2Router(monitor, users, bots) {
  const router = express.Router();
  const share = bots ? bots.share.bind(bots) : telegram;
  router.use((req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    if (!canAccess(req.user, PHASE2) || req.get("sec-fetch-site") === "cross-site") return res.sendStatus(403);
    const binaryChunk = req.method === "POST" && /^\/media\/[a-f0-9-]+\/chunk$/i.test(req.path) && req.is("application/octet-stream");
    if (req.method !== "GET" && (req.get("x-phase-2") !== "1" || !(binaryChunk || req.is("application/json")))) return res.sendStatus(403);
    if (!monitor.ready) return res.status(503).json({ message: "Phase 2 monitor is starting." });
    req.account = req.user.name;
    req.admin = req.user.isAdmin;
    next();
  });
  router.param("id", (req,res,next,id) => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ? next() : res.sendStatus(400));
  router.get("/events", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
    res.write("retry: 3000\n\n");
    const refresh = () => res.write("data: refresh\n\n");
    const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 20000);
    monitor.changes.on("change", refresh);
    const onAccess = (name, pages) => {
      if (name === req.account && !pages.includes(PHASE2)) res.end();
    };
    const onEnd = id => {
      if (id === req.session?.id) res.end();
    };
    const expiry = req.session && setTimeout(() => res.end(),
      Math.min(2147483647, Math.max(0, req.session.expiresAt - Date.now())));
    users.on("session-ended", onEnd);
    if (!req.admin) users.on("access", onAccess);
    res.on("close", () => {
      clearInterval(heartbeat);
      clearTimeout(expiry);
      users.off("session-ended", onEnd);
      monitor.changes.off("change", refresh);
      users.off("access", onAccess);
    });
  });
  router.get("/board", route(async (req, res) => {
    const [results, recent] = await Promise.all([
      pool.query(`SELECT r.*, h.key IS NOT NULL AS hidden FROM p2_results r
        LEFT JOIN p2_hidden h ON h.key=r.key AND h.account=$1 WHERE active ORDER BY changed_at DESC,key`, [req.account]),
      pool.query(`SELECT * FROM (${ledger} AND h.game_id=ANY($1::text[]) AND p.live_at IS NULL
        AND (p.starts IS NULL OR p.starts>now())) m WHERE previous IS NOT NULL ORDER BY at DESC,id DESC LIMIT 100`,
        [[...monitor.games.keys()]])
    ]);
    const rows = results.rows.filter(r => !monitor.closed(r.data)).map(r => ({
      ...r.data, firstAt: r.first_at, changedAt: r.changed_at, availableAt: r.available_at, hidden: r.hidden
    }));
    res.json({ rows, moves: recent.rows.map(movement).filter(r => !monitor.closed(r)), now: new Date(),
      confirmed: monitor.confirmed, admin: req.admin, mobile: mobile(req),
      destinations: req.admin ? (bots ? await bots.channels() : destinations()) : [], categories, publicKey: monitor.keys.publicKey });
  }));
  router.get("/history", route(async (req,res) => {
    const { game, player } = req.query;
    if (game && player) {
      const { rows } = await pool.query(ledger + " AND h.game_id=$1 AND h.player_key=$2 ORDER BY h.at,h.id", [game,player]);
      const estimates = await pool.query(`SELECT prediction,predicted_at,actual_odds,actual_fair,resolved_at FROM p2_estimates
        WHERE prediction->>'fdGame'=$1 AND prediction->>'playerKey'=$2 ORDER BY predicted_at,id`, [game,player]);
      const prices = monitor.closed({ fdGame: game }) ? [] : await playerPoints(game, player);
      return res.json({ moves: rows.map(movement), estimates: estimates.rows, prices });
    }
    const { rows } = await pool.query(`SELECT DISTINCT ON(game_id,player_key) * FROM (${ledger}) m
      ORDER BY game_id,player_key,at DESC,id DESC`);
    res.json(rows.map(movement).sort((a,b) => b.changedAt-a.changedAt));
  }));
  router.post("/hide", route(async (req,res) => {
    const { key, hidden, changedAt } = req.body;
    if (typeof hidden !== "boolean" || !Number.isFinite(Date.parse(changedAt))) return res.sendStatus(400);
    if (hidden) {
      const result = await pool.query(`INSERT INTO p2_hidden(account,key)
        SELECT $1,key FROM p2_results WHERE key=$2 AND active AND changed_at=$3 FOR UPDATE
        ON CONFLICT DO NOTHING`, [req.account,key,changedAt]);
      if (!result.rowCount) return res.status(409).json({ message: "The quote changed or is already hidden. Refresh and check it again." });
    } else await pool.query("DELETE FROM p2_hidden WHERE account=$1 AND key=$2", [req.account,key]);
    res.json({ hidden });
  }));
  router.post("/settlement", route(async (req,res) => {
    if (!req.admin || typeof req.body.confirmed !== "boolean") return res.sendStatus(403);
    await pool.query("INSERT INTO p2_config VALUES ('settlement',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [JSON.stringify(req.body.confirmed)]);
    monitor.confirmed = req.body.confirmed;
    await monitor.schedule(() => monitor.refresh());
    monitor.changes.emit("change");
    res.json({ confirmed: monitor.confirmed });
  }));
  router.post("/push", route(async (req,res) => {
    const { subscription, selected } = req.body;
    if (!validSubscription(subscription) || !Array.isArray(selected) || selected.length > 6 ||
      !selected.every(k => typeof k === "string" && Object.hasOwn(categories,k))) return res.sendStatus(400);
    if (selected.length) await pool.query(`INSERT INTO p2_push (endpoint,account,subscription,categories,session_id) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT(endpoint) DO UPDATE SET account=excluded.account,subscription=excluded.subscription,categories=excluded.categories,session_id=excluded.session_id`,
      [subscription.endpoint,req.account,subscription,selected,req.session?.id ?? null]);
    else await pool.query("DELETE FROM p2_push WHERE endpoint=$1 AND account=$2", [subscription.endpoint,req.account]);
    res.json({ selected });
  }));
  router.post("/push/status", route(async (req,res) => {
    const result = await pool.query("SELECT categories FROM p2_push WHERE endpoint=$1 AND account=$2 AND session_id IS NOT DISTINCT FROM $3", [req.body.endpoint,req.account,req.session?.id ?? null]);
    res.json({ selected: result.rows[0]?.categories ?? [] });
  }));
  router.post("/share", route(async (req,res) => {
    if (!req.admin || req.body.confirmed !== true) return res.sendStatus(403);
    const { rows: [row] } = await pool.query("SELECT data,changed_at FROM p2_results WHERE key=$1 AND active AND changed_at=$2",
      [req.body.key,req.body.changedAt]);
    if (!row || monitor.closed(row.data)) return res.sendStatus(409);
    await share(req.body.channel, message({ row: row.data, at: row.changed_at }).text);
    res.json({ sent: true });
  }));
  mountMedia(router, route, share);
  return router;
}
