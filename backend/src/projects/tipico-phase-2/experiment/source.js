import { matchPlayerKeys } from '../../../common/lines/normalize.js';
import { comparableMains } from '../../../common/lines/quality.js';
import { fairOdds } from '../../../../../shared/marketRules.mjs';
import { predict, margin } from './models.js';

// History is a change log, not a sequence of complete pages. Admit a batch
// only if both MAIN prices, held-out ALTs and *every* then-open milestone
// were observed together. Never carry forward an older milestone price.
const snapshots = `
WITH batches AS (
  SELECT h.game_id,h.player_key,h.market,h.at,
    max(h.line) FILTER (WHERE source='main' AND side='over' AND odds>1) AS line,
    max(h.line) FILTER (WHERE source='main' AND side='under' AND odds>1) AS under_line,
    max(h.odds) FILTER (WHERE source='main' AND side='over') AS over_price,
    max(h.odds) FILTER (WHERE source='main' AND side='under') AS under_price,
    count(*) FILTER (WHERE source='main' AND odds>1) AS main_count,
    sum(CASE WHEN source='milestone' AND event IN ('new','back','resumed') THEN 1
             WHEN source='milestone' AND event IN ('gone','suspended') THEN -1 ELSE 0 END) AS delta,
    count(*) FILTER (WHERE source='milestone' AND odds>1) AS present,
    json_agg(json_build_array(h.line,h.odds) ORDER BY h.line)
      FILTER (WHERE source='milestone' AND side='over' AND odds>1) AS milestones,
    json_agg(json_build_array(h.line,h.side,h.odds))
      FILTER (WHERE source='alt' AND odds>1) AS alts
  FROM line_odds_history h JOIN p2_games p USING(game_id)
  JOIN line_games g USING(book,game_id) LEFT JOIN line_scans s USING(book,game_id)
  WHERE h.book='fanduel' AND h.market IN ('points','rebounds','assists','pra') AND source IN ('main','milestone','alt')
    AND h.at<least(p.live_at,s.live_at,greatest(p.starts,p.pre_until),coalesce(g.start_time,s.scheduled))
  GROUP BY h.game_id,h.player_key,h.market,h.at
), observed AS (
  SELECT *,sum(delta) OVER (PARTITION BY game_id,player_key,market ORDER BY at) AS open_count
  FROM batches
)
SELECT game_id,player_key,market,at,line,over_price,under_price,milestones,alts
FROM observed WHERE present=open_count AND main_count=2 AND line=under_line AND alts IS NOT NULL`;

// Also use fully observed last pages, including stable prices not repeated
// in the change log. Matching the exact timestamp is essential here too.
const latest = `
SELECT o.game_id,o.player_key,o.market,o.last_seen_at AS at,
  max(line) FILTER (WHERE source='main') AS line,
  max(odds) FILTER (WHERE source='main' AND side='over') AS over_price,
  max(odds) FILTER (WHERE source='main' AND side='under') AS under_price,
  json_agg(json_build_array(line,odds) ORDER BY line) FILTER (WHERE source='milestone' AND side='over') AS milestones,
  json_agg(json_build_array(line,side,odds)) FILTER (WHERE source='alt') AS alts
FROM line_odds o JOIN line_games g USING(book,game_id) LEFT JOIN line_scans s USING(book,game_id)
JOIN p2_games p USING(game_id)
WHERE o.book='fanduel' AND o.market IN ('points','rebounds','assists','pra') AND source IN ('main','milestone','alt')
  AND o.gone_at IS NULL AND o.suspended_at IS NULL AND odds>1 AND (o.market<>'points' OR o.last_seen_at=g.main_seen_at)
  AND NOT EXISTS (
    SELECT 1 FROM line_odds other
    WHERE other.book=o.book AND other.game_id=o.game_id AND other.player_key=o.player_key
      AND other.market=o.market AND other.source IN ('main','milestone') AND other.gone_at IS NULL AND other.suspended_at IS NULL
      AND other.last_seen_at<>o.last_seen_at)
  AND o.last_seen_at<least(p.live_at,s.live_at,greatest(p.starts,p.pre_until),coalesce(g.start_time,s.scheduled))
GROUP BY o.game_id,o.player_key,o.market,o.last_seen_at
HAVING count(*) FILTER (WHERE source='main')=2 AND count(DISTINCT line) FILTER (WHERE source='main')=1
   AND count(*) FILTER (WHERE source='alt')>0`;

const fixtures = `
SELECT g.book,g.game_id,g.game_name,g.teams_key,coalesce(g.start_time,s.scheduled,p.starts) AS start,
  least(s.live_at,p.live_at,greatest(p.starts,p.pre_until),g.start_time,s.scheduled) AS cutoff,
  json_object_agg(o.player_key,o.player_name) AS players
FROM line_games g JOIN (SELECT DISTINCT ON (book,game_id,player_key)
  book,game_id,player_key,player_name FROM line_odds WHERE market IN ('points','rebounds','assists','pra')
  ORDER BY book,game_id,player_key,last_seen_at DESC) o USING(book,game_id)
LEFT JOIN line_scans s USING(book,game_id) LEFT JOIN p2_games p ON g.book='fanduel' AND p.game_id=g.game_id
WHERE g.book IN ('fanduel','tipico')
GROUP BY g.book,g.game_id,g.game_name,g.teams_key,s.scheduled,p.starts,s.live_at,p.live_at,p.pre_until`;

const tipico = `
SELECT game_id,player_key,market,side,line,odds,at,id FROM line_odds_history
WHERE book='tipico' AND market IN ('points','rebounds','assists','pra') AND source='main'
UNION ALL
SELECT game_id,player_key,market,side,line,odds,last_seen_at AS at,0 AS id FROM line_odds
WHERE book='tipico' AND market IN ('points','rebounds','assists','pra') AND source='main' AND gone_at IS NULL
ORDER BY at,id`;

const playerId = (game,key) => JSON.stringify([game,key]);
const quoteId = (game,key,market,side) => JSON.stringify([game,key,market,side]);

function tipicoLookup(games, quotes) {
  const matched=new Map(), history=new Map(), checks=new Map();
  const other=games.filter(g=>g.book==='tipico' && g.start);
  for (const fd of games.filter(g=>g.book==='fanduel' && g.start)) {
    const pairs=other.filter(tp=>tp.teams_key===fd.teams_key && Math.abs(+tp.start- +fd.start)<=3600000);
    if (pairs.length!==1) continue;
    const tp=pairs[0];
    if (games.some(g=>g!==fd && g.book==='fanduel' && g.start && g.teams_key===tp.teams_key &&
      Math.abs(+tp.start- +g.start)<=3600000)) continue;
    const names=new Map(Object.entries(fd.players)), visitors=new Map(Object.entries(tp.players));
    const aliases=matchPlayerKeys(names,visitors);
    for (const key of visitors.keys()) {
      const fkey=aliases.get(key) ?? key;
      if (names.has(fkey)) matched.set(playerId(fd.game_id,fkey),{tp,key});
    }
  }
  for (const q of quotes) {
    // At a full MAIN commit even unchanged rows are refreshed; missing
    // selections receive a withdrawal in the same transaction.
    if (q.odds>1) {
      if (!checks.has(q.game_id+":"+q.market)) checks.set(q.game_id+":"+q.market,[]);
      const times=checks.get(q.game_id+":"+q.market);
      if (+times.at(-1)!==+q.at) times.push(q.at);
    }
    const id=quoteId(q.game_id,q.player_key,q.market,q.side);
    if (!history.has(id)) history.set(id,[]);
    history.get(id).push(q);
  }
  return (batch,side)=>{
    const pair=matched.get(playerId(batch.game_id,batch.player_key));
    if (!pair || +batch.at >= +pair.tp.cutoff) return null;
    const rows=history.get(quoteId(pair.tp.game_id,pair.key,batch.market,side)) ?? [];
    // A whole Tipico side can move in one commit (gone + new). Use its
    // latest observation at or before the FD page, never a future quote.
    const last=rows.findLast(q=>q.at<=batch.at);
    const checked=checks.get(pair.tp.game_id+":"+batch.market)?.findLast(at=>at<=batch.at);
    if (!last || !checked || +checked<+last.at || batch.at-checked>=600000) return null;
    const live=rows.filter(q=>+q.at===+last.at && q.odds>1);
    if (new Set(live.map(q=>q.line)).size!==1) return null;
    return {...live[0],checked};
  };
}

// Select by input availability, never by actual odds, error or profit.
// A line means fixture + player + market + threshold + direction.
function rank(milestones, target, tp, proxyTip) {
  const below=milestones.filter(([x])=>x<target).length;
  const full=below>=2 && milestones.length-below>=2;
  return (full?8:milestones.length>=3?4:0)+(tp?2:0)+(proxyTip?1:0);
}

const selectionId = s=>JSON.stringify([s.gameId,s.playerKey,s.market,s.target,s.side]);

export function selectSamples(games,batches,quotes,previous=[]) {
  const match=tipicoLookup(games,quotes);
  const fixturesById=new Map(games.filter(g=>g.book==='fanduel' && g.cutoff).map(g=>[g.game_id,g]));
  const selected=new Map();
  // The last-page table is mutable. Keep previously captured snapshots on
  // subsequent runs, but honor corrections to fixture cutoffs.
  for (const old of previous) {
    const game=fixturesById.get(old.gameId);
    const at=new Date(old.at);
    if (!game || !(at<game.cutoff)) continue;
    const priority=rank(old.milestones,old.target,old.tp,old.proxyTip);
    selected.set(selectionId(old),{...old,at,rank:priority});
  }
  for (const batch of batches) {
    const g=fixturesById.get(batch.game_id);
    if (!g || batch.at>=g.cutoff || !batch.alts || !(batch.over_price>1 && batch.under_price>1)) continue;
    const main=[batch.line,batch.over_price,batch.under_price];
    const milestones=batch.milestones ?? [];
    const tip={over:match(batch,'over'),under:match(batch,'under')};
    for (const [target,side,odds] of batch.alts) {
      if (!['over','under'].includes(side) || !Number.isInteger(target+0.5) || !(odds>1) ||
          target===batch.line || milestones.some(([x])=>x===target)) continue;
      const id=JSON.stringify([g.game_id,batch.player_key,batch.market,target,side]);
      const same=q=>q && q.line===target && comparableMains(batch.line,target)
        ? {odds:q.odds,at:q.checked,priceAt:q.at,game:q.game_id} : null;
      const tp=same(tip[side]);
      const proxyTip=side==='over'?same(tip.under):null;
      const priority=rank(milestones,target,tp,proxyTip);
      const prior=selected.get(id);
      if (prior && (prior.rank>priority || (prior.rank===priority && prior.at<=batch.at))) continue;
      selected.set(id,{rank:priority,at:batch.at,gameId:g.game_id,game:g.game_name,playerKey:batch.player_key,
        player:g.players[batch.player_key] ?? batch.player_key,market:batch.market,side,target,main,milestones,
        alt:odds,tp,proxyTip});
    }
  }
  return [...selected.values()].map(({rank,...s})=>{
    const models=predict({main:s.main,milestones:s.milestones},s.target,s.side);
    return {...s,models,actual:fairOdds(s.alt,false,margin)};
  }).sort((a,b)=>b.at-a.at || a.gameId.localeCompare(b.gameId) || a.playerKey.localeCompare(b.playerKey)
    || a.target-b.target || a.side.localeCompare(b.side));
}

export async function collectSamples(client,previous=[]) {
  const read=async sql=>(await client.query(sql)).rows;
  const games=await read(fixtures);
  const quotes=await read(tipico);
  const batches=await read(snapshots);
  for (const row of await read(latest)) batches.push(row);
  const starts=await read("SELECT market,min(first_seen_at) AS first FROM line_odds WHERE book='fanduel' AND source='milestone' GROUP BY market");
  const since=new Map(starts.map(r=>[r.market,r.first]));
  return selectSamples(games,batches.filter(b=>since.has(b.market) && b.at>=since.get(b.market)),quotes,previous);
}
