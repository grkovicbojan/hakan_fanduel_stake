import express from "express";
import { canAccess, PHASE2, RESEARCH } from "../../../../shared/projects.mjs";
import { route } from "../../common/http.js";
import { pool } from "../../common/db/pool.js";
import { activeLineSql } from "../../common/lines/store.js";
import { mountProfiles, rosterPage } from "./profiles.js";
import { evaluateHistory } from "./evaluate.js";
import { mainTimeline } from "./alertHistory.js";
import { marketTitles } from "./alertData.js";
import { mountExperiment } from "./experiment/router.js";
import { recentActivity, playerHistory, marketHistory, archive, freshness } from "./history.js";
import { mountPersonal, personal, personalize, favoriteRows } from "./personal.js";
import { priceRow } from "../../../../shared/marketRules.mjs";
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
       AND p.live_at IS NULL AND (p.starts IS NULL OR greatest(p.starts,p.pre_until)>NOW())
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
  mountPersonal(router, route, monitor);
  mountProfiles(router,route);
  mountExperiment(router);
  if (bots) {
    router.get("/telegram",route(async(req,res)=>{
      res.json(await bots.subscriptions(req.admin ? null : req.account));
    }));
    router.post("/telegram",route(async(req,res)=>{
      res.json(await bots.subscriptions(req.admin ? null : req.account,req.body));
    }));
  }
  router.get("/board", route(async (req, res) => {
    const [results, recent, prefs, health, premium, channels, pushAllowed, markets] = await Promise.all([
      pool.query(`SELECT r.*, h.key IS NOT NULL AS hidden FROM p2_results r
        LEFT JOIN p2_hidden h ON h.key=r.key AND h.account=$1 WHERE active ORDER BY changed_at DESC,key`, [req.account]),
      recentActivity([...monitor.games.keys()]), personal(req.account), freshness(),
      bots?.premiumRules(req.account,req.admin),
      req.admin && bots ? bots.channelInfo() : null,
      req.admin || !users.pushRecipients || users.pushRecipients([req.account]).then(rows=>rows.includes(req.account)),
      pool.query(`SELECT o.game_id,o.player_key,max(o.changed_at) FILTER(WHERE o.source='main' AND o.market='points') AS changed,
          array_agg(DISTINCT CASE WHEN o.market='points' THEN 'Points · '||upper(o.source) ELSE replace(o.market,'_',' ') END) AS markets
        FROM line_odds o JOIN line_games g USING(book,game_id)
        WHERE o.book='fanduel' AND o.game_id=ANY($1::text[]) AND ${activeLineSql("o","g")}
        GROUP BY o.game_id,o.player_key`,[[...monitor.games.keys()]])
    ]);
    const candidates = results.rows.filter(r => !monitor.closed(r.data)).map(r => ({
      ...r.data, firstAt: r.first_at, changedAt: r.changed_at, availableAt: r.available_at, hidden: r.hidden
    }));
    const hiddenPlayers = new Set(prefs.hiddenPlayers.map(p=>p.player_key));
    const visible=candidates.filter(r=>!hiddenPlayers.has(r.playerKey));
    const rows = personalize(visible,prefs.rules);
    const current = new Map();
    for (const r of rows) if (r.fdGame && r.kind==="main") {
      const k = r.fdGame+":"+r.playerKey;
      if (!current.has(k)) current.set(k,{over:null,under:null});
      const p=current.get(k);
      p[r.side]=r.fdOdds;
      if (!p.changedAt || p.changedAt<r.changedAt) p.changedAt=r.changedAt;
      if (r.tpUrl) p.tpUrl=r.tpUrl;
    }
    const active = r=>!hiddenPlayers.has(r.playerKey) && !monitor.closed(r);
    for (const m of markets.rows) {
      const p=current.get(m.game_id+":"+m.player_key);
      if (p) { p.markets=m.markets; p.changedAt=m.changed ?? p.changedAt; }
    }
    const players=recent.players.filter(active).flatMap(m=>{
      const latest=current.get(m.fdGame+":"+m.playerKey);
      return latest ? [{...m, ...latest, lineAt:m.changedAt}] : [];
    });
    const paused = [];
    for (const [fdGame,game] of monitor.games) {
      const state = game.fd_state;
      if (!state?.paused?.length || state.seen < Date.now()-600000 || monitor.closed({fdGame})) continue;
      for (const [playerKey,sides] of Map.groupBy(state.paused, p=>p.playerKey)) {
        if (!hiddenPlayers.has(playerKey)) paused.push({fdGame, game:game.game_name, playerKey,
          player:sides[0].playerName, side:sides.map(p=>p.side).join(" / "), expires:state.seen+600000});
      }
    }
    res.json({ rows, players, paused, publications:(recent.publications ?? []).filter(active), moves: recent.moves.filter(active), activity:recent.activity.filter(active),
      rules:prefs.rules, hiddenPlayers:prefs.hiddenPlayers,
      favorites:favoriteRows(prefs.favorites.filter(f=>!hiddenPlayers.has(f.snapshot.playerKey)),rows),
      watch:prefs.watch.filter(w=>!hiddenPlayers.has(w.player_key)), health,
      premium:premium && {rules:premium,rows:personalize(visible,premium).filter(r=>r.relevant && r.equal && !r.model && !r.hidden)},
      now: new Date(), confirmed: monitor.confirmed, admin:req.admin,mobile:mobile(req),
      channelInfo:channels, pushAllowed, destinations: req.admin ? (channels ? Object.keys(channels) : destinations()) : [], categories, publicKey: monitor.keys.publicKey });
  }));
  router.get("/line-history",route(async(req,res)=>{
    const {game,player,market='points'}=req.query;
    if (typeof game!=='string' || !/^[a-z0-9_-]{1,80}$/i.test(game) ||
        typeof player!=='string' || !/^[a-z0-9_-]{1,120}$/i.test(player) ||
        typeof market!=='string' || !Object.hasOwn(marketTitles,market)) return res.sendStatus(400);
    if (market!=='points' && !canAccess(req.user,RESEARCH)) return res.sendStatus(403);
    const timeline=await mainTimeline(game,player,market);
    const first=timeline[0];
    const info=first??(await pool.query(`SELECT o.player_name AS player,g.game_name AS game
      FROM line_odds o JOIN line_games g USING(book,game_id)
      WHERE o.book='fanduel' AND o.game_id=$1 AND o.player_key=$2 AND o.market=$3 LIMIT 1`,[game,player,market])).rows[0];
    if(!info) return res.status(404).json({message:"No recorded market for this player and game."});
    res.json({game:info.game,player:info.player,market:marketTitles[market],
      timeline:timeline.map(({fdLine,over,under,changedAt,openingKnown})=>({fdLine,over,under,changedAt,openingKnown}))});
  }));
  router.get("/market-history",route(async(req,res)=>{
    const {game,player}=req.query;
    if (typeof game!=="string" || typeof player!=="string" || !game || !player) return res.sendStatus(400);
    res.json(await marketHistory(game,player));
  }));
  router.get("/history", route(async (req,res) => {
    const { game, player } = req.query;
    if (!game || !player) {
      const {q='',limit}=req.query;
      if (typeof q!=='string' || (limit!=null && (typeof limit!=='string' || !/^[1-9]\d{0,8}$/.test(limit)))) {
        return res.status(400).json({message:'Invalid archive search or limit.'});
      }
      return res.json(await archive(q.trim(),limit == null ? null : Number(limit)));
    }
    const [history,estimates,prices,tipico,profile] = await Promise.all([
      playerHistory(game,player),
      pool.query(`SELECT prediction,predicted_at,actual_odds,actual_fair,resolved_at FROM p2_estimates
        WHERE prediction->>'fdGame'=$1 AND prediction->>'playerKey'=$2 ORDER BY predicted_at,id`, [game,player]),
      monitor.closed({ fdGame: game }) ? [] : playerPoints(game, player),
      pool.query(`SELECT data->>'tpUrl' AS link FROM p2_results WHERE data->>'fdGame'=$1 AND data->>'playerKey'=$2
        AND data->>'tpUrl' IS NOT NULL ORDER BY changed_at DESC LIMIT 1`,[game,player]), rosterPage(player)
    ]);
    res.json({...history, profile, estimates:estimates.rows, prices, tpUrl:tipico.rows[0]?.link});
  }));
  router.get("/estimates",route(async(req,res)=>{
    const {q="",before}=req.query;
    if (typeof q!=="string" || (before!=null && !/^[1-9]\d{0,15}$/.test(before))) return res.sendStatus(400);
    const {rows}=await pool.query(`SELECT id,prediction,predicted_at,actual_odds,actual_fair,resolved_at FROM p2_estimates
      WHERE ($1::bigint IS NULL OR id<$1) AND ($2::text='' OR
      strpos(lower((prediction->>'player')||' '||(prediction->>'game')),lower($2))>0)
      ORDER BY id DESC LIMIT 50`,[before,q.trim()]);
    res.json(rows);
  }));
  router.get("/backtest",route(async(req,res)=>res.json(await evaluateHistory())));
  router.get("/accuracy",route(async(req,res)=>{
    const {rows}=await pool.query(`SELECT prediction->'model'->>'method' AS method,prediction->>'side' AS side,
      count(*)::int AS estimates,count(actual_fair)::int AS resolved,count(DISTINCT key) FILTER(WHERE actual_fair IS NOT NULL)::int AS markets,
      avg(abs((prediction->>'fair')::float8-actual_fair)) AS mae,
      avg((prediction->>'fair')::float8-actual_fair) AS bias FROM p2_estimates GROUP BY 1,2 ORDER BY 1,2`);
    res.json(rows);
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
    if (!validSubscription(subscription) || !Array.isArray(selected) || selected.length > Object.keys(categories).length ||
      !selected.every(k => typeof k === "string" && Object.hasOwn(categories,k))) return res.sendStatus(400);
    if (selected.length && !req.admin && users.pushRecipients && !(await users.pushRecipients([req.account])).length) {
      return res.status(403).json({message:'Device notifications are disabled for this account.'});
    }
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
    const personalRules = (await personal(req.account)).rules;
    const rules = bots ? await bots.shareRules(req.body.channel,personalRules) : req.body.channel==="premium" ? undefined : personalRules;
    const quoted=priceRow(row.data,rules ?? undefined);
    if (req.body.channel==="premium" && (!quoted.equal || !quoted.relevant)) {
      return res.status(409).json({message:"This quote does not meet the Premium minimum."});
    }
    await share(req.body.channel, message({ row: quoted, at: row.changed_at }).text, null, quoted.player);
    res.json({ sent: true });
  }));
  mountMedia(router, route, share, bots);
  return router;
}
