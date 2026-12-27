import { estimateCurve } from "../../../../shared/marketRules.mjs";
import { pool } from "../../common/db/pool.js";

// One forecast per later quote. Use only data already observed when that
// forecast was made. Never let the later ALT or its timestamp enter the model.
export function replayForecasts(samples, observations) {
  const grouped=Map.groupBy(observations,o=>JSON.stringify([o.game_id,o.player_key]));
  const groups=new Map(),seen=new Set();
  for (const sample of samples) {
    const {prediction:r,actual_fair:actual}=sample;
    if (!(actual>1) || !(sample.resolved_at>sample.predicted_at)) continue;
    const key=JSON.stringify([r.fdGame,r.playerKey,r.side,r.fdLine,+sample.resolved_at]);
    if (seen.has(key)) continue;
    seen.add(key);
    const records=grouped.get(JSON.stringify([r.fdGame,r.playerKey])) ?? [];
    const active=new Map();
    for (const o of records) {
      if (o.at>sample.predicted_at) break;
      const id=[o.source,o.side,o.line].join(":");
      if (o.event==="gone" || !(o.odds>1)) active.delete(id); else active.set(id,o);
    }
    const model=estimateCurve({
      opposite:r.inputs?.opposite,
      main:[r.reference,active.get("main:over:"+r.reference)?.odds,active.get("main:under:"+r.reference)?.odds],
      milestones:[...active.values()].filter(o=>o.source==="milestone" && o.side==="over").map(o=>[o.line,o.odds])
    },r.fdLine,r.side);
    if (!model || !Number.isFinite(r.fair)) continue;
    const id=model.method+":"+r.side;
    if (!groups.has(id)) groups.set(id,{method:model.method,side:r.side,n:0,baseline:0,mae:0,bias:0});
    const g=groups.get(id);
    g.n++;
    g.baseline+=Math.abs(r.fair-actual);
    g.mae+=Math.abs(model.fair-actual);
    g.bias+=model.fair-actual;
  }
  return [...groups.values()].map(g=>({...g,baseline:g.baseline/g.n,mae:g.mae/g.n,bias:g.bias/g.n}));
}

let cached;
export async function evaluateHistory() {
  if (cached && cached.until>Date.now()) return cached.data;
  const {rows:samples}=await pool.query(`SELECT * FROM (
      SELECT DISTINCT ON (prediction->>'fdGame',prediction->>'playerKey',prediction->>'side',prediction->>'fdLine',resolved_at)
        prediction,actual_fair,predicted_at,resolved_at FROM p2_estimates
        WHERE actual_fair IS NOT NULL AND predicted_at<resolved_at
        ORDER BY prediction->>'fdGame',prediction->>'playerKey',prediction->>'side',prediction->>'fdLine',resolved_at,predicted_at,id
    ) s ORDER BY resolved_at DESC LIMIT 1000`);
  const pairs=samples.map(r=>({game:r.prediction.fdGame,player:r.prediction.playerKey}));
  const {rows:observations}=await pool.query(`WITH needed AS (
    SELECT DISTINCT game,player FROM jsonb_to_recordset($1) x(game text,player text))
    SELECT h.game_id,h.player_key,h.source,h.line,h.side,h.odds,h.event,h.at
    FROM needed n JOIN line_odds_history h ON h.game_id=n.game AND h.player_key=n.player
    WHERE h.book='fanduel' AND h.market='points' AND h.source IN ('main','milestone')
    ORDER BY h.at,h.id`,[JSON.stringify(pairs)]);
  const data={samples:samples.length,rows:replayForecasts(samples,observations)};
  cached={until:Date.now()+60000,data};
  return data;
}
