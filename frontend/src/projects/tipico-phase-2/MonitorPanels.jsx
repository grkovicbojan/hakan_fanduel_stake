import { useEffect, useState } from "react";
import { marketLabels } from "../../../../shared/markets.mjs";
import { defaults } from "../../../../shared/marketRules.mjs";
import { phase } from "./api.js";
import { elapsed, date, precise, odds, signed } from "./tools.js";
import { listHealth } from "../../common/tipicoHealth.js";
import { playerUrl, tipicoUrl } from "./fanduel.js";

const states = {
  quarantined:"Unverified player line excluded", waiting:"Waiting for first read", missing:"No player section detected", empty:"No player prices",
  incomplete:"Incomplete read held", loading:"Still loading", stalled:"Control stalled", unparsed:"No supported points rows"
};

export function Health({ data, now }) {
  const when = at => at ? <time title={precise(at)}>{date(at)} · {elapsed(at,now)} ago</time> : "Not observed";
  return <div className="p2-health">{data.map(r=>{
    const stale=!r.retrieved || now-Date.parse(r.retrieved)>600000;
    const held=r.held?.length ?? 0;
    const list=listHealth(r.list,now);
    const waiting=list?.waiting && !held && !r.warning;
    const label=r.warning || (list?.problem || waiting ? list.label : stale ? "Stale" : "Prices current");
    return <details key={r.book}>
      <summary><b>{r.book==="fanduel" ? "FanDuel" : "Tipico"}</b>
        <span className={waiting ? "muted" : stale || r.warning || list?.problem ? "p2-red" : held ? "p2-warn" : "p2-green"}>
          {label}{held ? " · "+held+" held" : ""}</span>
        {list && <small>NBA list · {elapsed(r.list.checkedAt,now)} ago · {list.detail}</small>}
        <small>Last prices · {when(r.retrieved)}</small>
      </summary>
      {waiting && <p>Live games are excluded. New games are checked automatically.</p>}
      <small>Last game check · {when(r.attempted)}</small>
      <small>Line change · {when(r.line)}</small>
      <small>Odds change · {when(r.odds)}</small>
      {held>0 && <p>Incomplete reads do not refresh stored prices. Quotes expire after 10 minutes.</p>}
      {r.held?.map((g,i)=><div className="p2-held" key={i}>
        {g.link ? <a href={g.link} target="_blank" rel="noreferrer">{g.game} ↗</a> : g.game}
        <small>{states[g.state] || g.state} · {when(g.at)}</small>
        {g.details?.headers!=null && <small>{g.details.headers} headers · {g.details.matched} player groups · {g.details.opened} opened</small>}
      </div>)}
    </details>;
  })}</div>;
}

export function Pricing({ rules, reload }) {
  const [form,setForm]=useState(rules);
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState("");
  async function save(next) {
    setBusy(true);setNote("");
    try {
      await phase("/preferences",{margin:Number(next.margin),minimum:Number(next.minimum)});
      setForm(next);
      await reload();
      setNote("Saved. Comparisons and alerts use your settings.");
    } catch(e) {setNote(e.message);} finally {setBusy(false);}
  }
  return <form className="p2-rules" onSubmit={e=>{e.preventDefault();save(form);}}>
    <h3>My comparison rules</h3>
    <div className="p2-fields">
      {[["minimum","Minimum value (%)"],["margin","FanDuel margin (%)"]].map(([k,label])=>
        <label key={k}>{label}<input type="number" inputMode="decimal" min="0" step="any" required
          value={form[k]} onChange={e=>{setForm({...form,[k]:e.target.value});setNote("");}}/></label>)}
    </div>
    <small>No upper limit. Only positive values on identical posted lines qualify. Different main lines are not filtered by value.</small>
    <div className="p2-actions">
      <button disabled={busy} className="p2-primary">Apply &amp; save</button>
      <button disabled={busy} type="button" onClick={()=>save(defaults)}>Restore 2% / 7%</button>
    </div>
    {note && <p role="status">{note}</p>}
  </form>;
}

export function Accuracy() {
  const [data,setData]=useState(null);
  const [error,setError]=useState("");
  const [replay,setReplay]=useState(null);
  useEffect(()=>{phase("/backtest").then(setReplay).catch(e=>setError(e.message));},[]);
  useEffect(()=>{phase("/accuracy").then(setData).catch(e=>setError(e.message));},[]);
  return <div className="p2-item">
    <h3>Forecast accuracy · all recorded games</h3>
    <p>Each estimate is compared with the first later FanDuel ALT at the same line and side. The historical reference margin is 7%. Multiple estimates can resolve against one quote.</p>
    {error || (!data ? "Loading…" : !data.length ? "No forecasts recorded yet." : data.map(r=>
      <div key={r.method+r.side} className="p2-held">
        <strong>{r.side.toUpperCase()} · {r.method}</strong>
        <small>{r.resolved} / {r.estimates} resolved · {r.markets} comparison keys</small>
        <small>Mean absolute difference {odds(r.mae)} · Mean signed difference {signed(r.bias,4)}</small>
      </div>))}
    <h3>Historical replay · one forecast per settled quote</h3>
    <p>Rebuild the earliest forecast for each later price using only previously observed MAIN and milestone prices.
      Compare absolute errors on the same samples. Lower is better. This replay cannot prove future accuracy.</p>
    {replay && <>
      <small>{replay.rows.reduce((n,r)=>n+r.n,0)} reproducible / {replay.samples} distinct later quotes · Latest 1,000 · 7% reference margin</small>
      {replay.rows.map(r=><div className="p2-held" key={r.method+r.side}>
        <strong>{r.side.toUpperCase()} · {r.method} · {r.n} samples</strong>
        <small>Recorded error {odds(r.baseline)} · Replayed error {odds(r.mae)} · Signed difference {signed(r.bias,4)}</small>
      </div>)}
    </>}
  </div>;
}

export function Move({ m, open, now, watch, toggle, current=false }) {
  const first=m.previous==null, up=m.lineDiff>0;
  const recent=now-Date.parse(m.changedAt)<300000;
  const label={fdodds:"Odds",movement:"Line",publication:m.openingKnown?"New listing":"First seen",gone:"Withdrawn",back:"Returned"}[m.type];
  const url = playerUrl({...m,side:"both"}) ?? m.fdUrl;
  const changed = (side,prev) => m[prev]!=null && m[prev]!==m[side] ? odds(m[prev])+" → " : "";
  return <div className="p2-move">
    <div>
      <div className="p2-tags">{label && <span>{label}</span>}
        {recent && <b className={first && m.type==="publication"?"p2-new":"p2-updated"}>{m.type==="publication"?"NEW":"UPDATED"}</b>}
      </div>
      <strong>{m.player}</strong><small>{m.game} · Player Points</small>
      <small>{url && <a href={url} target="_blank" rel="noreferrer">FanDuel ↗</a>} {m.tpUrl && <a href={tipicoUrl(m.tpUrl,m.player)} target="_blank" rel="noreferrer">Tipico ↗</a>}</small>
    </div>
    <div>
      <strong>{current ? "Latest " : first ? "" : m.previous!==m.fdLine ? m.previous+" → " : ""}{m.fdLine}
        {!current && !!m.lineDiff && <span className={up?"p2-green":"p2-red"}> {up?"↑":"↓"} {signed(m.lineDiff)}</span>}</strong>
      <small>Over {changed("over","oldOver")}{odds(m.over)} · Under {changed("under","oldUnder")}{odds(m.under)}</small>
      {m.markets && <small>{m.markets.join(" · ")}</small>}
      {m.opening!=null && <small>{m.openingKnown?"Observed opening":"First observed"} {m.opening} · O {odds(m.openingOver)} / U {odds(m.openingUnder)}</small>}
    </div>
    <small>{precise(m.changedAt)}<br/>{elapsed(m.changedAt,now)} ago</small>
    {open && <div className="p2-actions">
      {toggle && <button aria-pressed={watch} onClick={()=>toggle(m)}>{watch?"Watching":"Watch"}</button>}
      <button onClick={()=>open(m)}>History</button>
    </div>}
  </div>;
}

export function WatchRow({ item, players, now, open, mutate }) {
  const [saving,setSaving]=useState(null);
  const matches=players.filter(r=>r.playerKey===item.player_key);
  const selected=item.markets ?? ["main"];
  const update=(action,alerts,markets=selected)=>mutate("/watch",{action,playerKey:item.player_key,alerts,markets});
  return <section className="p2-tracked">
    <div className="p2-line">
      <strong>{item.player}</strong>
      <div className="p2-actions">
        <label><input type="checkbox" checked={saving ?? item.alerts} disabled={saving!=null} onChange={async e=>{
          const enabled=e.target.checked;
          setSaving(enabled);
          try { await update("settings",enabled); } finally { setSaving(null); }
        }}/> Player alerts</label>
        <button disabled={saving!=null} onClick={()=>update("remove")}>Remove</button>
      </div>
    </div>
    <div className="p2-filters" aria-label="Markets for player alerts">
      {Object.entries(marketLabels).map(([id,label])=>{
        const on=selected.includes(id);
        return <button key={id} disabled={saving!=null || (on && selected.length===1)}
          aria-pressed={on} onClick={()=>update("settings",item.alerts,on ? selected.filter(x=>x!==id) : [...selected,id])}>
          {on?"✓ ":""}{label}
        </button>;
      })}
    </div>
    <small>Choose which FanDuel markets can trigger player alerts. Keep at least one selected.</small>
    {matches.map(m=><Move key={m.key} m={m} now={now} current open={open}/>)}
    {!matches.length && <small>No current FanDuel main. Monitoring will resume when a new game is listed.</small>}
    <button onClick={()=>open(null,item.player)}>All games &amp; history</button>
  </section>;
}

export function Favorite({ item, mutate, now, open }) {
  const [threshold,setThreshold]=useState(item.threshold ?? "");
  const {snapshot:s,current:r}=item;
  const link=playerUrl(r ?? s) ?? s.fdUrl;
  const update=(action,alerts)=>mutate("/favorites",{bet:item.bet,action,alerts,threshold:threshold==="" ? null : Number(threshold)});
  const price=v=>v==null?"—":signed(v,2)+"%";
  return <section className="p2-tracked">
    <div className="p2-line"><strong>{s.player} · {s.side.toUpperCase()} {s.tpLine}</strong>
      <div className="p2-actions">
        {link && <a href={link} target="_blank" rel="noreferrer">FanDuel ↗</a>}
        {s.tpUrl && <a href={tipicoUrl(s.tpUrl,s.player)} target="_blank" rel="noreferrer">Tipico ↗</a>}
        <button onClick={()=>open(r ?? {...s,archived:true})}>Details</button>
        <button onClick={()=>update("remove")}>Remove</button>
      </div>
    </div>
    <small>{s.game} · Player Points · Added {date(item.added_at)}</small>
    <p>Value when saved <b>{price(s.value)}</b> → now <b>{price(r?.value)}</b></p>
    <small>FanDuel {s.fdLine} @ {odds(s.fdOdds)} → {r ? r.fdLine+" @ "+odds(r.fdOdds) : "Unavailable"}</small>
    <small>Tipico {s.tpLine} @ {odds(s.tpOdds)} → {r ? r.tpLine+" @ "+odds(r.tpOdds) : item.movedTo!=null ? "Line moved to "+item.movedTo+" · original unavailable" : "Unavailable"}</small>
    <small>Changes to the original line or its availability are reported separately from value crossings.</small>
    <small>Last change {date(r?.changedAt ?? item.movedAt ?? s.changedAt)} · {elapsed(r?.changedAt ?? item.movedAt ?? s.changedAt,now)} ago</small>
    <form className="p2-actions" onSubmit={e=>{e.preventDefault();update("settings",true);}}>
      <label>Alert at (%) <input type="number" min="0" step="any" placeholder="Any change" value={threshold} onChange={e=>setThreshold(e.target.value)}/></label>
      <button className="p2-primary">{item.alerts?"Save threshold":"Enable bet alerts"}</button>
      {item.alerts && <button type="button" onClick={()=>update("settings",false)}>Disable</button>}
    </form>
  </section>;
}
