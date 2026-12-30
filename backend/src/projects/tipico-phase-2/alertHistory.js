import {pool} from '../../common/db/pool.js';
import {playerHistory} from './history.js';

// Value signals use the existing points ledger. Additional markets have
// separate MAIN change logs and must never borrow a points opening.
export async function mainTimeline(game,player,market='points') {
  if(market==='points') return (await playerHistory(game,player)).timeline;
  const {rows}=await pool.query(`SELECT h.at,h.line,h.side,h.odds,g.game_name,
    o.player_name FROM line_odds_history h
    JOIN line_games g USING(book,game_id)
    JOIN line_odds o USING(book,game_id,player_key,source,side,market,line)
    JOIN p2_games p ON p.game_id=h.game_id
    WHERE h.book='fanduel' AND h.game_id=$1 AND h.player_key=$2 AND h.source='main' AND h.market=$3
      AND (p.live_at IS NULL OR h.at<p.live_at)
      AND (p.starts IS NULL OR h.at<greatest(p.starts,p.pre_until))
    ORDER BY h.at,h.id`,[game,player,market]);
  return marketTimeline(rows);
}

export function marketTimeline(rows) {
  const live=new Map(), result=[];
  for (const [,batch] of Map.groupBy(rows,r=>+r.at)) {
    for(const r of batch) {
      const id=r.side+':'+r.line;
      if(r.odds==null) live.delete(id); else live.set(id,r);
    }
    const prices=[...live.values()], last=result.at(-1);
    if(new Set(prices.map(p=>p.line)).size>1) continue;
    const r=batch[0],fdLine=prices[0]?.line??last?.fdLine;
    if(fdLine==null) continue;
    const odds=side=>prices.find(p=>p.side===side)?.odds??null;
    const over=odds('over'),under=odds('under');
    if(last && last.fdLine===fdLine && last.over===over && last.under===under) continue;
    result.push({game:r.game_name,player:r.player_name,fdLine,over,under,changedAt:r.at,openingKnown:false});
  }
  return result;
}

// Share only the in-flight read for this event, including opposite sides
// and destinations. A slow archive must not hold back a live alert.
export function historyForBatch(read=mainTimeline) {
  const pending=new Map();
  return row=>{
    if(!row.fdGame || !row.playerKey) return Promise.resolve([]);
    const market=row.market??'points';
    const key=JSON.stringify([row.fdGame,row.playerKey,market]);
    if(!pending.has(key)) {
      const query=Promise.resolve().then(()=>read(row.fdGame,row.playerKey,market)).catch(()=>[]);
      let timer;
      const timeout=new Promise(resolve=>{
        timer=setTimeout(()=>resolve([]),180);
        timer.unref();
      });
      pending.set(key,Promise.race([query,timeout]).finally(()=>clearTimeout(timer)));
    }
    return pending.get(key);
  };
}
