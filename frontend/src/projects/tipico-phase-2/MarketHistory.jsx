import { useState, useEffect } from "react";
import { marketId, marketLabels, selectionLabel } from "../../../../shared/markets.mjs";
import { phase } from "./api.js";
import { odds, precise } from "./tools.js";
import { playerUrl } from "./fanduel.js";

export function MarketHistory({row, board, main, children}) {
  const [market,setMarket]=useState("main");
  const [extra,setExtra]=useState([]);
  const [line,setLine]=useState("");
  const [limit,setLimit]=useState(50);
  const [error,setError]=useState("");
  useEffect(()=>{
    let alive=true;
    if (!row.fdGame) return;
    phase("/market-history?"+new URLSearchParams({game:row.fdGame,player:row.playerKey}))
      .then(results=>{if (alive) setExtra(results);}).catch(e=>{if(alive) setError(e.message);});
    return ()=>{alive=false;};
  },[row.fdGame,row.playerKey,board.activity[0]?.key]);
  if (!row.fdGame) return null;
  const subset=extra.filter(r=>marketId(r)===market);
  const choices=[...new Set(subset.map(r=>r.line))].sort((a,b)=>a-b);
  const visible=subset.filter(r=>line==="" || r.line===Number(line));
  return <section className="p2-market-history">
    <h4>FanDuel line &amp; odds history</h4>
    <div className="p2-filters">{Object.entries(marketLabels).map(([key,label])=>
      <button key={key} aria-pressed={market===key} onClick={()=>{setMarket(key);setLine("");setLimit(50);}}>
        {label} · {key==="main" ? main?.length ?? 0 : extra.filter(r=>marketId(r)===key).length}
      </button>)}</div>
    {market==="main" ? <><small>Earliest first · Times are observed, not guaranteed publication times.</small>{children}</> :
      <>
        {choices.length>1 && <select aria-label="Filter historical line" value={line} onChange={e=>{setLine(e.target.value);setLimit(50);}}>
          <option value="">All lines</option>
          {choices.map(n=><option key={n} value={n}>{market==="milestone" ? (n+0.5)+"+" : n}</option>)}
        </select>}
        <small>Latest first · {visible.length} observed events · Prices at the time of detection</small>
        {error && <p role="alert">{error}</p>}
        {!visible.length && !error && <p>No recorded prices for this market.</p>}
        {visible.slice(0,limit).map(r=>{
          const url=market==="alt" && r.odds ? playerUrl({...row,kind:"alt",model:null,side:r.side,fdLine:r.line,fdOdds:r.odds}) : null;
          return <div className="p2-market-event" key={r.id}>
            <b>{url ? <a href={url} target="_blank" rel="noreferrer">{selectionLabel(r)} ↗</a> : selectionLabel(r)}</b>
            <span>{r.previous!=null && odds(r.previous)+" → "}{r.event==="suspended"?"Paused":r.odds==null?"Withdrawn":odds(r.odds)}
              {r.event==="new"?" · First seen":r.event==="back"?" · Returned":r.event==="resumed"?" · Resumed":""}</span>
            <small>{precise(r.at)}</small>
          </div>;
        })}
        {visible.length>limit && <button onClick={()=>setLimit(limit+50)}>Show more</button>}
      </>}
  </section>;
}
