import { marketLabels } from "../../../../shared/markets.mjs";
import { pool } from "../../common/db/pool.js";
import { UserError } from "../../common/http.js";
import { defaults, validPercent, priceRow, meets } from "../../../../shared/marketRules.mjs";

export function rulesFrom(input) {
  if (!validPercent(input?.minimum) || !validPercent(input?.margin)) {
    throw new UserError("Enter a non-negative minimum and margin percentage.");
  }
  return { minimum:input.minimum, margin:input.margin };
}

export async function personal(account) {
  const [settings, favorites, watch, hiddenPlayers] = await Promise.all([
    pool.query("SELECT minimum,margin FROM p2_preferences WHERE account=$1",[account]),
    pool.query("SELECT bet, snapshot, alerts, threshold, added_at FROM p2_favorites WHERE account=$1 ORDER BY added_at DESC",[account]),
    pool.query("SELECT player_key, player, alerts, markets, added_at FROM p2_watch WHERE account=$1 ORDER BY added_at DESC",[account]),
    pool.query("SELECT player_key,player,hidden_at FROM p2_hidden_players WHERE account=$1 ORDER BY hidden_at DESC",[account])
  ]);
  return { rules:settings.rows[0] ?? defaults, favorites:favorites.rows, watch:watch.rows, hiddenPlayers:hiddenPlayers.rows };
}

export function personalize(rows, rules) {
  const priced = rows.map(r => priceRow(r,rules));
  const models = new Map(priced.filter(r=>r.model).map(r=>[r.key,r]));
  const attached = new Set(priced.map(r=>r.estimateKey).filter(Boolean));
  return priced.filter(r=>!r.inputs || (r.model && !attached.has(r.key))).map(r=>{
    const prediction = r.model ? r : models.get(r.estimateKey);
    if (prediction && prediction.bet===r.bet && prediction.compatible) {
      r.estimate = { model:prediction.model, fair:prediction.fair, value:prediction.value, inputs:prediction.inputs };
      r.fair=prediction.fair;
      r.value=prediction.value;
      // The presentation value belongs to the target, not to the original
      // pair of different posted lines.
      r.ev=r.equal ? prediction.ev : null;
      r.valueAt=prediction.changedAt;
      r.relevant=meets(r.value,rules.minimum);
      r.hidden=Boolean(r.hidden || prediction.hidden);
    }
    return r;
  });
}

export function favoriteRows(favorites, rows) {
  const active = new Map(rows.filter(r=>r.bet && !r.superseded).map(r=>[r.bet,r]));
  return favorites.map(f=> {
    const current = active.get(f.bet);
    const moved = !current && rows.find(r=>r.tpGame===f.snapshot.tpGame && r.playerKey===f.snapshot.playerKey &&
      r.side===f.snapshot.side && r.kind==="main" && r.tpLine!=null);
    return { ...f, current:current || null, movedTo:moved?.tpLine ?? null, movedAt:moved?.changedAt };
  });
}

export function mountPersonal(router, route, monitor) {
  const changed = res => { monitor.changes.emit("change"); res.json({ok:true}); };
  router.post("/preferences", route(async(req,res)=>{
    const {margin,minimum}=rulesFrom(req.body);
    await pool.query(`INSERT INTO p2_preferences(account,margin,minimum) VALUES ($1,$2,$3)
      ON CONFLICT(account) DO UPDATE SET margin=$2,minimum=$3`,[req.account,margin,minimum]);
    changed(res);
  }));
  router.post("/player-visibility",route(async(req,res)=>{
    const {playerKey,hidden}=req.body;
    if (typeof playerKey!=="string" || !playerKey || typeof hidden!=="boolean") throw new UserError("Choose a player.");
    if (hidden) {
      const result=await pool.query(`INSERT INTO p2_hidden_players(account,player_key,player)
        SELECT $1,$2,data->>'player' FROM p2_results WHERE active AND data->>'playerKey'=$2 LIMIT 1
        ON CONFLICT(account,player_key) DO UPDATE SET player=excluded.player`,[req.account,playerKey]);
      if (!result.rowCount) throw new UserError("Player no longer available. Refresh and try again.");
    } else await pool.query("DELETE FROM p2_hidden_players WHERE account=$1 AND player_key=$2",[req.account,playerKey]);
    changed(res);
  }));
  router.post("/favorites", route(async(req,res)=>{
    const {bet,action,alerts,threshold,key,changedAt}=req.body;
    if (action==="add") {
      const {rows:[found]}=await pool.query("SELECT * FROM p2_results WHERE key=$1 AND active AND changed_at=$2",[key,changedAt]);
      if (!found || monitor.closed(found.data) || found.data.model || found.data.superseded ||
          !found.data.tpGame || !found.data.fdGame || found.data.tpLine==null) {
        return res.status(409).json({message:"Quote changed or unavailable. Refresh to try again."});
      }
      const {rules}=await personal(req.account);
      const snapshot = priceRow(found.data,rules);
      if (!snapshot.bet) throw new UserError("Select a paired bet.");
      await pool.query(`INSERT INTO p2_favorites(account,bet,snapshot) VALUES ($1,$2,$3)
        ON CONFLICT DO NOTHING`, [req.account,snapshot.bet,{...snapshot, firstAt:found.first_at,changedAt:found.changed_at}]);
    } else if (action==="remove") {
      await pool.query("DELETE FROM p2_favorites WHERE account=$1 AND bet=$2",[req.account,bet]);
    } else if (action==="settings" && typeof alerts==="boolean" && (threshold===null || validPercent(threshold))) {
      await pool.query("UPDATE p2_favorites SET alerts=$3,threshold=$4 WHERE account=$1 AND bet=$2",
        [req.account,bet,alerts,threshold]);
    } else throw new UserError("Invalid favorite settings.");
    changed(res);
  }));
  router.post("/watch",route(async(req,res)=>{
    const {playerKey,action,alerts}=req.body;
    if (action==="add") {
      const {rowCount}=await pool.query(`INSERT INTO p2_watch(account,player_key,player)
        SELECT $1,player_key,player_name FROM line_mainline_history
        WHERE book='fanduel' AND market='points' AND player_key=$2 ORDER BY at DESC LIMIT 1
        ON CONFLICT(account,player_key) DO UPDATE SET player=excluded.player`, [req.account,playerKey]);
      if (!rowCount) throw new UserError("Select a known FanDuel player.");
    } else if (action==="remove") {
      await pool.query("DELETE FROM p2_watch WHERE account=$1 AND player_key=$2",[req.account,playerKey]);
    } else if (action==="settings" && typeof alerts==="boolean") {
      const markets=req.body.markets;
      if (markets!==undefined && (!Array.isArray(markets) || !markets.length ||
        !markets.every(k=>typeof k==="string" && Object.hasOwn(marketLabels,k)))) throw new UserError("Choose at least one supported market.");
      await pool.query("UPDATE p2_watch SET alerts=$3,markets=coalesce($4,markets) WHERE account=$1 AND player_key=$2",
        [req.account,playerKey,alerts,markets && [...new Set(markets)]]);
    } else throw new UserError("Invalid watchlist settings.");
    changed(res);
  }));
}

// Subscriptions and a per-item switch must both allow private alerts.
// A threshold is a crossing, not a recurring alert on every price above it.
export function deliveryFor(event, selected, profile = {}, premium = false) {
  const { type, row, prior } = event;
  if (profile.playerHidden) return null;
  if (type==="favoriteStatus") {
    return !premium && profile.favorite?.bet===row.bet && selected.includes("favorite")
      ? {...event,type:"favorite"} : null;
  }
  if (type==="watchMarket") {
    if (premium || !profile.watch || !selected.includes("watch")) return null;
    const details=row.details.filter(c=>profile.markets?.includes(c.kind));
    return details.length ? {...event,type:"watch",row:{...row,details}} : null;
  }
  if (type==="forecast" && row.model && !premium && !profile.hidden && !row.superseded) {
    const rules=profile.rules ?? defaults;
    const priced=priceRow(row,rules);
    if (!priced.model) return null;
    const old=prior && priceRow(prior,rules);
    const favorite=profile.favorite;
    if (favorite?.bet===priced.bet && selected.includes("favorite") &&
        (favorite.threshold==null || (meets(priced.value,favorite.threshold) &&
          (!old || old.bet!==priced.bet || !meets(old.value,favorite.threshold))))) {
      return {...event,type:"favorite",row:priced};
    }
    if (!meets(priced.value,rules.minimum)) return null;
    const fresh=!old || old.bet!==priced.bet || !meets(old.value,rules.minimum);
    const candidates=[...(fresh ? ["forecast","new"] : []), ...(event.also ?? [])];
    const category=candidates.find(k=>selected.includes(k));
    return category ? {...event,type:category,row:priced} : null;
  }
  if (row.model || row.superseded) return null;
  if (["movement","publication","fdodds"].includes(type)) {
    if (premium) return null;
    if (selected.includes(type)) return event;
    return profile.watch && (profile.markets ?? ["main"]).includes("main") && selected.includes("watch") ? {...event,type:"watch"} : null;
  }
  if (type==="restored") return selected.includes(type) && !premium ?
    {...event,row:priceRow(row,profile.rules ?? defaults)} : null;
  if (!row.kind) return selected.includes(type) && !premium ? event : null;
  const rules = profile.rules ?? defaults;
  const priced = priceRow(row,rules);
  const old = prior && priceRow(prior,rules);
  const favorite = profile.favorite;
  const threshold = favorite?.threshold;
  if (!premium && favorite && selected.includes("favorite") && priced.bet===favorite.bet &&
      (threshold==null || (meets(priced.value,threshold) && (!old || old.bet!==priced.bet || !meets(old.value,threshold))))) {
    return {...event,type:"favorite",row:priced};
  }
  if (!priced.relevant || (premium && !priced.equal) || profile.hidden) return null;
  const fresh = !old?.relevant || old.bet!==priced.bet || old.equal!==priced.equal;
  const options = [
    ...(priced.equal && fresh ? ["identical"] : []),
    ...(fresh ? ["new"] : []), type, ...(event.also ?? [])
  ];
  const category = options.find(k=>selected.includes(k));
  return category ? {...event,type:category,row:priced} : null;
}

export async function recipientProfiles(event) {
  const r = event.row;
  if (!r.kind && !r.playerKey) return new Map();
  const { rows } = await pool.query(`WITH targets AS (
    SELECT account FROM p2_preferences
    UNION SELECT account FROM p2_favorites WHERE bet=$1 AND alerts
    UNION SELECT account FROM p2_watch WHERE player_key=$2 AND alerts
    UNION SELECT account FROM p2_hidden_players WHERE player_key=$2
    UNION SELECT account FROM p2_hidden WHERE key=$3)
    SELECT t.account,p.margin,p.minimum,f.bet,f.threshold,w.player_key,w.markets,h.key,hp.player_key AS hidden_player
    FROM targets t LEFT JOIN p2_preferences p USING(account)
    LEFT JOIN p2_favorites f ON t.account=f.account AND f.bet=$1 AND f.alerts
    LEFT JOIN p2_watch w ON t.account=w.account AND w.player_key=$2 AND w.alerts
    LEFT JOIN p2_hidden_players hp ON t.account=hp.account AND hp.player_key=$2
    LEFT JOIN p2_hidden h ON t.account=h.account AND h.key=$3`, [r.bet,r.playerKey,r.key]);
  return new Map(rows.map(x=>[x.account, { rules:x.margin==null ? defaults : x,
    watch:!!x.player_key, markets:x.markets, favorite:x.bet ? x : null, hidden:!!x.key, playerHidden:!!x.hidden_player }]));
}

// The portal and collector use separate databases. A reused user name must
// not inherit private subscriptions, preferences or saved selections.
export async function clearPrivateState(account) {
  await pool.query(`WITH prefs AS (DELETE FROM p2_preferences WHERE account=$1),
    saved AS (DELETE FROM p2_favorites WHERE account=$1),
    watched AS (DELETE FROM p2_watch WHERE account=$1),
    hidden_players AS (DELETE FROM p2_hidden_players WHERE account=$1),
    hidden AS (DELETE FROM p2_hidden WHERE account=$1),
    devices AS (DELETE FROM p2_push WHERE account=$1)
    UPDATE p2_media SET account='retired:' || gen_random_uuid()::text WHERE account=$1`, [account]);
}

// Track the original bet identity across a MAIN/ALT switch. Losing a quote
// is not a value crossing; it is an independent, private status transition.
export function favoriteTransitions(previous, current, at) {
  const available = new Set(current.filter(r=>!r.model && !r.superseded && r.bet).map(r=>r.bet));
  const seen=new Set(), events=[];
  for (const old of previous) {
    if (!old.bet || old.model || old.superseded || seen.has(old.bet) || available.has(old.bet)) continue;
    seen.add(old.bet);
    const next=current.find(r=>r.tpGame===old.tpGame && r.playerKey===old.playerKey && r.side===old.side &&
      r.kind==="main" && r.tpLine!=null);
    const moved=next && next.tpLine!==old.tpLine;
    events.push({type:"favoriteStatus",at,row:{game:old.game,player:old.player,playerKey:old.playerKey,
      fdGame:old.fdGame,fdUrl:old.fdUrl,tpGame:old.tpGame,tpUrl:old.tpUrl,start:old.start,bet:old.bet,side:old.side,
      status:moved ? "Tipico "+old.side+" "+old.tpLine+" moved to "+next.tpLine+" · Original unavailable" :
        "Tipico "+old.side+" "+old.tpLine+" · Comparison unavailable"}});
  }
  return events;
}
