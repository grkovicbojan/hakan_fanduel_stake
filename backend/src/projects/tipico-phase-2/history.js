import { pool } from "../../common/db/pool.js";
import { lastTipicoList } from "../../common/lines/tipicoList.js";
import { bookUrl } from "./compare.js";
import { ledger, movement, openingWindow } from "./monitor.js";

const active = " AND h.game_id=ANY($1::text[]) AND p.live_at IS NULL AND (p.starts IS NULL OR greatest(p.starts,p.pre_until)>now())";
const validPrice = `h.book='fanduel' AND h.market='points' AND h.source='main'
  AND (p.live_at IS NULL OR h.at<p.live_at)
  AND (p.starts IS NULL OR h.at<greatest(p.starts,p.pre_until))
  AND (p.starts IS NOT NULL OR p.live_at IS NOT NULL OR p.monitored)`;

// For each observation show the entire two-sided quote, not just whichever
// individual price changed. Removals and reappearances are explicit, too.
export function timeline(moves, prices) {
  const grouped = new Map();
  for (const m of moves) grouped.set(+new Date(m.changedAt), { move:m, changes:[] });
  for (const price of prices) {
    const t = +new Date(price.at);
    if (!grouped.has(t)) grouped.set(t,{changes:[]});
    grouped.get(t).changes.push(price);
  }
  const out = [];
  let current;
  for (const [t,{move,changes}] of [...grouped].sort(([a],[b])=>a-b)) {
    if (!move && !current) continue;
    const next = { ...(move ?? current), oldOver:current?.over, oldUnder:current?.under,
      changedAt:new Date(t), key:"observation:"+t };
    if (move) {
      next.type = current ? "movement" : "publication";
    } else {
      next.previous = current.fdLine;
      next.lineDiff = 0;
      for (const price of changes) if (price.line===current.fdLine) next[price.side]=price.odds;
      if (next.over===current.over && next.under===current.under) continue;
      const events = changes.filter(p => p.line===current.fdLine).map(p=>p.event);
      next.type = events.includes("suspended") ? "suspended" : events.includes("resumed") ? "resumed" :
        next.over==null && next.under==null ? "gone" :
        current.over==null && current.under==null ? "back" : "fdodds";
    }
    out.push(next);
    current = next;
  }
  return out;
}

export async function playerHistory(game,player) {
  const args=[game,player];
  const [lines, prices]=await Promise.all([
    pool.query(ledger + " AND h.game_id=$1 AND h.player_key=$2" + openingWindow + " ORDER BY h.at,h.id",args),
    pool.query(`SELECT h.at,h.side,h.line,h.odds,h.event FROM line_odds_history h JOIN p2_games p USING(game_id)
      WHERE ${validPrice} AND h.game_id=$1 AND h.player_key=$2 ORDER BY h.at,h.id`,args)
  ]);
  const moves=lines.rows.map(movement);
  return {moves,timeline:timeline(moves,prices.rows)};
}

export async function recentActivity(games) {
  if (!games.length) return {moves:[],activity:[],players:[]};
  const args=[games];
  const [lines, odds] = await Promise.all([
    pool.query(`SELECT * FROM (${ledger}${active}${openingWindow}) m ORDER BY at DESC,id DESC`, args),
    pool.query(`WITH recent AS (
      SELECT DISTINCT h.game_id,h.player_key,h.at,h.line FROM line_odds_history h JOIN p2_games p USING(game_id)
      WHERE ${validPrice}${active} AND h.event='change'
        AND NOT EXISTS(SELECT 1 FROM line_mainline_history l WHERE l.game_id=h.game_id AND l.player_key=h.player_key
          AND l.at=h.at AND l.book=h.book AND l.market=h.market)
      ORDER BY h.at DESC LIMIT 100)
      SELECT r.*,side,prices,latest_at FROM recent r CROSS JOIN (VALUES ('over'),('under')) AS sides(side)
      CROSS JOIN LATERAL (SELECT max(part.at) AS latest_at,array_agg(part.odds ORDER BY part.at DESC,part.id DESC) prices FROM (
        SELECT h.at,h.id,h.odds FROM line_odds_history h WHERE h.game_id=r.game_id AND h.player_key=r.player_key
          AND h.at<=r.at AND h.book='fanduel' AND h.market='points' AND h.source='main' AND h.side=sides.side
          AND h.line=r.line ORDER BY h.at DESC,h.id DESC LIMIT 2
      ) part) past`,args)
  ]);
  const latest=new Map(), activity=[], moves=[], publications=[];
  for (const raw of lines.rows) {
    const m=movement(raw);
    const key=m.fdGame+":"+m.playerKey;
    if (!latest.has(key)) latest.set(key,m);
    if (m.previous==null) publications.push({...m,type:"publication"});
    if (m.previous!=null && moves.length<100) moves.push(m);
    if (activity.length<200) activity.push({...m,type:m.previous==null?"publication":"movement"});
  }
  const changes=new Map();
  for (const raw of odds.rows) {
    const parent=latest.get(raw.game_id+":"+raw.player_key);
    if (!parent || !raw.prices) continue;
    const key=parent.key+":"+raw.at.getTime();
    const item=changes.get(key) ?? {...parent,key,type:"fdodds",changedAt:raw.at,fdLine:raw.line,previous:raw.line,lineDiff:0,
      over:null,under:null};
    item[raw.side]=raw.prices[0];
    item[raw.side==="over"?"oldOver":"oldUnder"]=+raw.latest_at===+raw.at ? raw.prices[1] : raw.prices[0];
    changes.set(key,item);
  }
  activity.push(...changes.values());
  return {moves,publications,activity:activity.sort((a,b)=>b.changedAt-a.changedAt).slice(0,200),players:[...latest.values()]};
}

// Select the last pre-match line first, then search the entire archive. The
// limit applies only after ordering by the latest line or price observation.
export async function archive(query = '', limit = null) {
  const {rows}=await pool.query(`WITH latest AS (
      SELECT DISTINCT ON(game_id,player_key) * FROM (${ledger}${openingWindow}) m
      ORDER BY game_id,player_key,at DESC,id DESC
    )
    SELECT l.*,count(*) OVER() AS total,o.latest_over,u.latest_under,greatest(l.at,o.price_at,u.price_at) AS last_at
    FROM latest l
    LEFT JOIN LATERAL (
      SELECT h.odds AS latest_over,h.at AS price_at FROM line_odds_history h
      WHERE h.game_id=l.game_id AND h.player_key=l.player_key AND h.at>=l.at AND h.line=l.line
        AND h.book='fanduel' AND h.source='main' AND h.market='points' AND h.side='over'
        AND (l.live_at IS NULL OR h.at<l.live_at) AND (l.starts IS NULL OR h.at<greatest(l.starts,l.pre_until))
      ORDER BY h.at DESC, h.id DESC LIMIT 1
    ) o ON true
    LEFT JOIN LATERAL (
      SELECT h.odds AS latest_under,h.at AS price_at FROM line_odds_history h
      WHERE h.game_id=l.game_id AND h.player_key=l.player_key AND h.at>=l.at AND h.line=l.line
        AND h.book='fanduel' AND h.source='main' AND h.market='points' AND h.side='under'
        AND (l.live_at IS NULL OR h.at<l.live_at) AND (l.starts IS NULL OR h.at<greatest(l.starts,l.pre_until))
      ORDER BY h.at DESC, h.id DESC LIMIT 1
    ) u ON true
    WHERE $1::text='' OR strpos(lower(l.player_name||' '||l.game_name),lower($1))>0
    ORDER BY last_at DESC,l.id DESC LIMIT $2`,[query,limit]);
  const items = rows.map(r=>({...movement(r),over:r.latest_over,under:r.latest_under,changedAt:r.last_at,lineAt:r.at}));
  return limit == null ? items : {items,total:Number(rows[0]?.total ?? 0)};
}

export async function freshness() {
  const {rows}=await pool.query(`SELECT b.book,
    (SELECT max(o.last_seen_at) FROM line_odds o WHERE o.book=b.book AND o.market='points' AND o.source='main') AS retrieved,
    (SELECT at FROM line_mainline_history h WHERE h.book=b.book AND market='points' AND NOT is_opening
      AND EXISTS (SELECT 1 FROM line_mainline_history old WHERE old.book=h.book AND old.game_id=h.game_id
        AND old.player_key=h.player_key AND old.market=h.market AND old.at<h.at) ORDER BY at DESC LIMIT 1) AS line,
    (SELECT at FROM line_odds_history o WHERE o.book=b.book AND market='points' AND source='main'
      AND event='change' ORDER BY at DESC LIMIT 1) AS odds,
    (SELECT max(attempted_at) FROM line_scans WHERE book=b.book) AS attempted,
    (SELECT jsonb_agg(jsonb_build_object('game',g.game_name,'state',s.state,'at',s.attempted_at,
      'details',s.details,'link',g.page_url) ORDER BY s.attempted_at DESC) FROM line_scans s
      JOIN line_games g USING(book,game_id) WHERE s.book=b.book AND s.state NOT IN ('prices','live')
      AND s.attempted_at>now()-interval '12 minutes' AND (g.start_time IS NULL OR g.start_time>now())) AS held
    FROM (VALUES ('fanduel'),('tipico')) AS b(book)`);
  const tipico = rows.find(r=>r.book==="tipico");
  if (tipico) tipico.list = lastTipicoList();
  // Expose health only, never client identities, network addresses, or raw logs.
  if ((await pool.query("SELECT to_regclass('ext_clients') AS clients")).rows[0]?.clients) {
    const clients = await pool.query(`SELECT DISTINCT ON(kind) kind,running,last_seen_at,summary
      FROM ext_clients ORDER BY kind,last_seen_at DESC`);
    for (const r of rows) {
      const client=clients.rows.find(c=>c.kind===(r.book==="tipico"?"tipico":"sportsbook"));
      if (!client) continue;
      if (!client.running) r.warning="Collector stopped";
      else if (Date.now()-client.last_seen_at.getTime()>75000) r.warning="Collector offline";
      else if (/\b[1-9]\d* errors\b|last page sent .*(?:failed|refused)/i.test(client.summary)) r.warning="Retrieval failed";
    }
  }
  for (const r of rows) for (const h of r.held ?? []) h.link=bookUrl({book:r.book,page_url:h.link});
  return rows;
}

// Keep the pre-match boundary and pair each price with its own predecessor,
// never a different line, side or market for the same player.
export async function marketHistory(game, player) {
  const result=await pool.query(`SELECT h.id,h.market,h.source,h.side,h.line,h.odds,h.event,h.at,
    lag(h.odds) OVER (PARTITION BY h.source,h.market,h.side,h.line ORDER BY h.at,h.id) AS previous
    FROM line_odds_history h JOIN p2_games p USING(game_id)
    WHERE h.book='fanduel' AND h.game_id=$1 AND h.player_key=$2
      AND h.source IN ('alt','milestone','combo')
      AND ((h.market='points' AND h.source IN ('alt','milestone')) OR h.market IN ('double_double','triple_double'))
      AND (p.live_at IS NULL OR h.at<p.live_at)
      AND (p.starts IS NULL OR h.at<greatest(p.starts,p.pre_until))
      AND (p.starts IS NOT NULL OR p.live_at IS NOT NULL OR p.monitored)
    ORDER BY h.at DESC,h.id DESC`, [game,player]);
  return result.rows;
}
