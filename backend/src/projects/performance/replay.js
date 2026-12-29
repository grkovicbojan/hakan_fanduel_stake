// Paper study only. No monitor, push, Telegram or bookmaker dependencies.
import {matchPlayerKeys} from '../../common/lines/normalize.js';
import {switchingPlayers} from '../../common/lines/quality.js';
import {evaluate,fixedQuote,closing} from './pricing.js';

const freshness=600000;
const stamp=r=>JSON.stringify([r.id,r.tpOdds,r.source,r.fair,r.margin,r.minimum]);
const shape=q=>[q.source,q.fair,q.raw,q.fdMain,q.tpMain,q.tpCurrent].join(':');
const section=r=>[r.book,r.market,r.source,r.source==='alt'?r.player_key:r.source==='milestone'?r.line:''].join(':');
const identity=r=>[r.player_key,r.line,r.side].join(':');

// Some legacy schedules were overwritten by a rematch. Require overlapping
// observation windows and a one-to-one fixture in both directions. A
// conflicting schedule needs exact home/away order and a near-game read.
export function pairFixtures(targets,references) {
  function matches(t,f) {
    if (t.teams_key!==f.teams_key || t.first>t.last || f.first>f.last ||
        t.first-f.last>=freshness || f.first-t.last>=freshness) return false;
    return (f.start && Math.abs(f.start-t.start)<=3600000) ||
      (f.game_name===t.game_name && f.last>=t.first && t.last>=f.first && Math.abs(f.last-t.start)<12*3600000);
  }
  return targets.map(tp=>{
    const found=references.filter(f=>matches(tp,f));
    const fd=found.length===1 && targets.filter(t=>matches(t,found[0])).length===1 ? found[0]:null;
    return {tp,fd};
  });
}

// The archive is a change log. Each committed section refreshes the
// still-open prices in THAT section only. Never backfill an observation
// from a later price or treat a later last_seen_at as proof across a gap.
function applyBatch(sections,batch,at) {
  const touched=new Set();
  for (const r of batch) {
    const key=section(r),id=identity(r);
    if(!sections.has(key)) sections.set(key,new Map());
    const prices=sections.get(key);
    if(r.event==='confirm') {
      const previous=prices.get(id);
      if(previous?.odds===r.odds) prices.set(id,{...previous,last_seen_at:at});
      continue;
    }
    if(r.event==='gone' || !(r.odds>1)) prices.delete(id);
    else prices.set(id,{...r,last_seen_at:at});
    touched.add(key);
  }
  for(const key of touched) {
    const prices=sections.get(key);
    for(const [id,r] of prices) if(r.last_seen_at!==at) prices.set(id,{...r,last_seen_at:at});
  }
}

function addTick(bet,at,quote) {
  const prev=bet.ticks.at(-1);
  if(prev && shape(prev.quote)===shape(quote)) {
    if (quote.observed && quote.observed>prev.quote.observed) prev.confirmed=quote.observed;
    return;
  }
  bet.ticks.push({at,quote});
}

export function replayGame({tp,fd,cutoff,events,settings,tipoff=cutoff}) {
  const roster=new Map(Object.entries(fd.players));
  const tipico=new Map(Object.entries(tp.players));
  const aliases=matchPlayerKeys(roster,tipico);
  const matched=new Map();
  const reasons=new Map();
  for (const key of tipico.keys()) {
    const other=aliases.get(key)??key;
    if(roster.has(other)) matched.set(other,key);
    reasons.set(key,roster.has(other)?'noPrice':'unmatched');
  }
  const rows=events.filter(r=>r.at<cutoff && (r.book==='fanduel' ? r.game_id===fd.game_id :
    r.book==='tipico' && r.game_id===tp.game_id && r.source==='main'));
  rows.sort((a,b)=>a.at-b.at || (a.event==='confirm')-(b.event==='confirm') || Number(a.id)-Number(b.id));
  const groups=Map.groupBy(rows,r=>+r.at);
  const sections=new Map(),bets=new Map(),pending=new Map();
  let oldMain=new Map(),held=new Set();
  function acceptBefore(end) {
    for(const [key,item] of pending) {
      if(item.due>=end) continue;
      pending.delete(key);
      if(item.due>=item.expires) continue;
      const entry={...item.pick,origin:'history',triggeredAt:item.at,method:'change-log-v1'};
      const bet={entry,at:new Date(item.due),ticks:[]};
      addTick(bet,bet.at,fixedQuote(entry,item.book));
      bets.set(key,bet);
      reasons.set(entry.tpKey,'recorded');
    }
  }
  for(const [ms,batch] of groups) {
    // Confirm the pending selection before seeing any later price.
    acceptBefore(ms);
    const at=new Date(ms);
    applyBatch(sections,batch,at);
    const active=[];
    for(const prices of sections.values()) for(const r of prices.values()) {
      if (ms-r.last_seen_at>=freshness) continue;
      const game=r.book==='fanduel'?fd:tp;
      active.push({...r,player_name:game.players[r.player_key]??r.player_key,
        teams_key:game.teams_key,game_name:game.game_name,start:tp.start});
    }
    if(batch.some(r=>r.book==='fanduel' && r.source==='main')) {
      const game=active.filter(r=>r.book==='fanduel');
      const main=game.filter(r=>r.source==='main');
      const changed=switchingPlayers(game.map(r=>({...r,playerKey:r.player_key})),oldMain,true);
      for (const key of held) if(!batch.some(r=>r.book==='fanduel' && r.source==='main' &&
        r.player_key===key && r.odds>1)) changed.add(key);
      held=changed;
      oldMain=new Map(main.map(r=>[identity(r),r]));
    }
    const book=evaluate(active.filter(r=>r.book!=='fanduel'||!held.has(r.player_key)),settings);
    for(const bet of bets.values()) addTick(bet,at,fixedQuote(bet.entry,book));
    const chosen=new Set();
    for(const pick of book.candidates) {
      const key=pick.playerKey;
      if(matched.get(key)!==pick.tpKey || bets.has(key) || chosen.has(key)) continue;
      if(reasons.get(pick.tpKey)==='noPrice') reasons.set(pick.tpKey,'below');
      if(!pick.qualifies) continue;
      chosen.add(key);
      reasons.set(pick.tpKey,'unstable');
      const prev=pending.get(key);
      const expires=Math.min(+pick.observed,+pick.tpAt)+freshness;
      const same=prev && prev.expires>ms && stamp(prev.pick)===stamp(pick);
      pending.set(key,{pick,book,expires,at:same?prev.at:at,due:same?prev.due:ms+1000});
    }
    for(const key of pending.keys()) if(!chosen.has(key)) pending.delete(key);
    acceptBefore(ms+1);
  }
  acceptBefore(+cutoff);
  for(const bet of bets.values()) {
    const ticks=bet.ticks.map(t=>t.confirmed?{at:t.at,quote:{...t.quote,observed:t.confirmed}}:t);
    bet.closing={...closing(ticks,tipoff,bet.entry),basis:'Jump ball'};
  }
  return {bets:[...bets.values()],reasons};
}
