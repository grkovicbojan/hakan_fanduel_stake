import { fairOdds, valuePercent, estimateCurve } from '../../../../shared/marketRules.mjs';
import { marketNames, directions, sources, validCuts } from '../../../../shared/research.mjs';
import { matchPlayerKeys } from '../../common/lines/normalize.js';
import { comparableMains } from '../../common/lines/quality.js';
import { UserError } from '../../common/http.js';

export function settingsFrom(input) {
  const {enabled,minimum,margin,markets,sides,sources:types,valueCuts,oddsCuts}=input??{};
  const options=(values,catalog)=>Array.isArray(values) && values.length && values.every(v=>typeof v==='string' && Object.hasOwn(catalog,v));
  if (typeof enabled!=='boolean' || ![margin,minimum].every(n=>Number.isFinite(n)&&n>=0) ||
      !options(markets,marketNames) || !options(sides,directions) || !options(types,sources) ||
      !validCuts(valueCuts) || !validCuts(oddsCuts)) throw new UserError('Check the thresholds, ranges and selected markets, sides and price sources.');
  return {enabled,minimum,margin,markets,sides,sources:types,valueCuts,oddsCuts};
}

export const playerMarket=(game,player,market)=>JSON.stringify([game,player,market]);
const oneLine=rows=>new Set(rows.map(o=>o.line)).size===1 ? rows[0]?.line : null;
const mains=rows=>rows.filter(o=>o.source==='main');
const exact=(rows,line,side)=>rows.find(o=>o.line===line && o.side===side);

// The study tracks the original threshold even when neither book lists it
// as MAIN anymore. An implied price is never promoted to a posted close.
export function priceAt(rows,line,side,margin) {
  const main=mains(rows), fdMain=oneLine(main);
  if (main.length && fdMain==null) return null;
  const alt=rows.filter(o=>o.source==='alt');
  const price=exact(main,line,side)??exact(alt,line,side);
  if (price) return {fdMain,source:price.source,raw:price.odds,fair:fairOdds(price.odds,false,margin),observed:price.last_seen_at};
  const opposite=side==='under'?exact(alt,line,'over'):null;
  const ladder=rows.filter(o=>o.source==='milestone' && o.side==='over');
  const inputs=opposite ? {opposite:opposite.odds} : {
    main:[fdMain,main.find(o=>o.side==='over')?.odds??null,main.find(o=>o.side==='under')?.odds??null],
    milestones:ladder.map(o=>[o.line,o.odds]).sort((a,b)=>a[0]-b[0])
  };
  const result=estimateCurve(inputs,line,side,margin);
  if (!result) return null;
  return {fdMain,source:opposite?'derived':'estimated',raw:null,inputs,fair:result.fair,
    observed:opposite?.last_seen_at??new Date(Math.min(...[...ladder,...main].map(o=>+o.last_seen_at)))};
}

export function evaluate(rows,settings) {
  const byBook=book=>rows.filter(o=>o.book===book);
  const fd=byBook('fanduel'),tp=byBook('tipico');
  const index=quotes=>Map.groupBy(quotes,r=>playerMarket(r.game_id,r.player_key,r.market));
  const fdIndex=index(fd),tpIndex=index(tp);
  const candidates=[];
  const games=quotes=>[...Map.groupBy(quotes,o=>o.game_id).values()];
  const fg=games(fd),tg=games(tp);
  const same=(a,b)=>a[0].teams_key===b[0].teams_key && Math.abs(+a[0].start- +b[0].start)<=3600000;
  const names=list=>new Map(list.map(o=>[o.player_key,o.player_name]));
  for (const others of tg) {
    const pairs=fg.filter(g=>same(g,others));
    if (pairs.length!==1 || tg.filter(g=>same(g,pairs[0])).length!==1) continue;
    const game=pairs[0], f=game[0];
    const aliases=matchPlayerKeys(names(game),names(others));
    for (const t of mains(others)) {
      const playerKey=aliases.get(t.player_key)??t.player_key;
      if (oneLine(mains(tpIndex.get(playerMarket(t.game_id,t.player_key,t.market))))==null) continue;
      const player=fdIndex.get(playerMarket(f.game_id,playerKey,t.market));
      if (!player) continue;
      const quote=priceAt(player,t.line,t.side,settings.margin);
      if (!quote || !Number.isFinite(quote.fair) || quote.fair<=1 ||
          !comparableMains(quote.fdMain??t.line,t.line) || (quote.fdMain==null && t.line>=60)) continue;
      const id=JSON.stringify([f.game_id,t.game_id,playerKey,t.market,t.side,t.line]);
      const value=valuePercent(t.odds,quote.fair);
      const qualifies=settings.markets.includes(t.market) && settings.sides.includes(t.side) &&
        settings.sources.includes(quote.source) && value>0 && value+1e-12>=settings.minimum;
      candidates.push({id,game:f.game_name,teams:f.teams_key,fdGame:f.game_id,tpGame:t.game_id,
        playerKey,tpKey:t.player_key,player:player[0].player_name,market:t.market,side:t.side,line:t.line,
        start:f.start,tpOdds:t.odds,tpAt:t.last_seen_at,margin:settings.margin,minimum:settings.minimum,
        ...quote,value,qualifies});
    }
  }
  candidates.sort((a,b)=>b.value-a.value || a.id.localeCompare(b.id));
  return {candidates,fdIndex,tpIndex};
}

export function fixedQuote(entry,book) {
  const {fdGame,tpGame,playerKey,tpKey,side,line,market,margin,tpOdds}=entry;
  const fd=book.fdIndex.get(playerMarket(fdGame,playerKey,market))??[];
  const tp=mains(book.tpIndex.get(playerMarket(tpGame,tpKey,market))??[]);
  const q=priceAt(fd,line,side,margin);
  const tpMain=oneLine(tp);
  return {source:q?.source??null, raw:q?.raw??null, fair:q?.fair??null,
    value:valuePercent(tpOdds,q?.fair), fdMain:q?.fdMain??oneLine(mains(fd)),tpMain,
    tpCurrent:tp.find(t=>t.side===side && t.line===tpMain)?.odds??null,
    observed:q?.observed??null};
}

export function closing(ticks,cutoff,entry) {
  const valid=ticks.filter(t=>+new Date(t.at)<+cutoff && t.quote.fair && t.quote.observed &&
    +new Date(t.quote.observed)<+cutoff);
  const posted=valid.findLast(t=>['main','alt'].includes(t.quote.source));
  const computed=valid.findLast(t=>['estimated','derived'].includes(t.quote.source));
  function point(t) {
    if (!t) return null;
    const q=t.quote;
    const age=Math.round((+cutoff- +new Date(q.observed))/1000);
    return {source:q.source,observed:q.observed,fair:q.fair,raw:q.raw,
      age,stale:age>=600,value:valuePercent(entry.tpOdds,q.fair)};
  }
  return {posted:point(posted),calculated:point(computed)};
}
