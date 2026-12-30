import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { phase, phaseUrl } from "./api.js";
import { MarketHistory } from "./MarketHistory.jsx";
import { PlayerFinder } from "./PlayerFinder.jsx";
import { american, playerUrl, tipicoUrl } from "./fanduel.js";
import { Capture, Evidence, Settings, Share } from "./Settings.jsx";
import { date, elapsed, odds, orderBy, precise, signed } from "./tools.js";
import { Move, Health, Favorite, WatchRow, Accuracy, ForecastHistory } from "./MonitorPanels.jsx";
import {TRACKER,RESEARCH,canAccess} from "../../../../shared/projects.mjs";
import {TrackButton} from "../performance/TrackButton.jsx";
import "./phase2.css";

const FullHistory = lazy(()=>import("./FullHistory.jsx"));
const ModelComparison = lazy(()=>import("./ModelComparison.jsx"));
const tabs = { feed: "Comparisons", moves: "FanDuel moves", main: "All main lines", history: "History", favorite: "Favorites", watch: "Watchlist", hidden: "Hidden", media: "Evidence", accuracy: "Accuracy", models: "Model Comparison" };
const filters = { all:"All comparisons", different:"Different lines", equal:"Identical lines", below:"Below minimum" };
const sorts = { changedAt: "Last update", firstAt: "First detected", start: "Game start", lineDiff: "Line gap", oddsDiff: "Odds gap", ev: "Value %" };
const params = new URLSearchParams(location.search);
const match = (r,q) => [r.game,r.player,r.side].join(" ").toLowerCase().includes(q.toLowerCase().trim());

function Quote({ label, line, price, href, red, source, side }) {
  return <div className="p2-quote">
    <small>{href ? <a href={href} target="_blank" rel="noreferrer">{label} ↗</a> : label}</small>
    {source && <b className={"fd-type " + source.toLowerCase()}>{source}</b>}
    <strong className={red ? "p2-red" : ""}>{line ?? "—"}</strong>
    <span>{odds(price)}</span>
    {side && price > 1 && <small className="p2-us-price">{side} {american(price)}</small>}
  </div>;
}

function Card({ row: r, board, canTrack, now, hide, hidePlayer, open, toggle, star }) {
  const updated = r.valueAt ?? r.changedAt;
  const recent = now - Date.parse(updated) < 300000;
  const badge = updated === r.firstAt ? "New" : "Updated";
  const gap = r.mainDiff ?? r.lineDiff;
  const red = Boolean(gap);
  const label = r.estimate ? (r.estimate.model.derived ? "Derived" : "Estimated") : "";
  const ev = r.value;
  const favorite = board.favorites.some(f=>f.bet===r.bet);
  const watching = board.watch.some(w=>w.player_key===r.playerKey);
  return <article className="p2-result">
    <div className="p2-name">
      <div className="p2-tags">
        <span>{r.model ? label : r.kind === "alt" ? "FD ALT" : "Main"} · {r.side}</span>
        {r.equal && !r.model && <b className="p2-same">Same line</b>}
        {r.superseded && <b>ALT posted</b>}
        {recent && <b className={badge === "New" ? "p2-new" : "p2-updated"}>{badge}</b>}
      </div>
      <strong>{r.player}</strong><small>{r.game}</small>
      <small title={r.start && precise(r.start)}>{r.delayed ? "Delayed · awaiting tip-off" : "Starts "+date(r.start)}</small>
    </div>
    <div className="p2-prices">
      <Quote label="FanDuel" side={r.side} line={r.fdLine} price={r.fdOdds} href={r.model ? null : playerUrl(r) ?? r.fdUrl} source={r.fdGame && (r.model ? "Model" : r.kind === "alt" ? "ALT" : "Main")} red={red}/>
      <Quote label="Tipico" line={r.tpLine} price={r.tpOdds} href={tipicoUrl(r.tpUrl,r.player)} source={r.tpGame && "Main"} red={red}/>
      <div className="p2-quote"><small>Fair FD</small>
        {label && <b className="p2-estimate-tag">{label}</b>}
        <strong>{odds(r.fair)}</strong><span>{label ? "At "+r.tpLine : !r.equal && r.fdLine!=null ? "MAIN "+r.fdLine : "× "+(1+r.margin/100)}</span></div>
      <div className="p2-quote"><small>Value</small>
        {label && <b className="p2-estimate-tag">{label}</b>}
        <strong className={ev > 0 ? "p2-green" : ev < 0 ? "p2-red" : ""}>{ev == null ? "—" : signed(ev,2)+"%"}</strong>
        <span className={red ? "p2-red" : ""}>{red ? "Δ " + signed(gap) : gap === 0 ? "Same line" : "Unpaired"}</span>
      </div>
    </div>
    <div className="p2-dates">
      <small title={precise(r.firstAt)}>First · {date(r.firstAt)}</small>
      <small title={precise(updated)}>Update · {date(updated)}</small>
      <small>Available · {elapsed(r.availableAt, now)}{r.oddsDiff != null && " · Odds Δ " + signed(r.oddsDiff,4)}</small>
    </div>
    <div className="p2-actions">
      {canTrack && r.bet && !r.superseded && r.fair && (r.equal || r.estimate) && <TrackButton key={r.bet} comparison={r}/>}
      {r.fdGame && <button aria-pressed={watching} onClick={()=>toggle(r)}>{watching?"Watching":"Watch"}</button>}
      {r.bet && !r.model && !r.superseded && <button aria-pressed={favorite} onClick={()=>star(r)}>{favorite?"★ Saved":"☆ Favorite"}</button>}
      <button onClick={()=>hidePlayer(r.playerKey,true)} title="Hide this player across lines and games until you show them again">Hide player</button>
      <button onClick={() => hide(r)}>{r.hidden ? "Restore" : "Hide line"}</button>
      <button onClick={() => open(r)}>Details</button>
    </div>
    {r.kind === "alt" && r.reference!=null && r.reference!==r.tpLine && <div className="p2-model">
      FanDuel MAIN {r.reference} → Tipico MAIN {r.tpLine} · Δ {signed(gap)}
    </div>}
  </article>;
}

function Details({ row, board, close, uploaded, now }) {
  const dialog = useRef();
  const [data,setData] = useState(null);
  const [error,setError] = useState("");
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(()=>{
    const cancel=new AbortController();
    if (row.fdGame) phase("/history?" + new URLSearchParams({ game: row.fdGame, player: row.playerKey }),undefined,cancel.signal)
      .then(r=>{if (!cancel.signal.aborted) {setData(r);setError("");}})
      .catch(e => {if (!cancel.signal.aborted) setError(e.message);});
    return () => cancel.abort();
  }, [row.key,row.fdGame,row.playerKey,row.changedAt,row.valueAt]);
  return <dialog ref={dialog} className="p2-dialog" onCancel={close}>
    <div className="p2-line"><h3>{row.player} · Player Points</h3><button onClick={close}>Close</button></div>
    <p>{row.game} · {date(row.start)}</p>
    <PlayerFinder row={row} prices={data?.prices} admin={board.admin} profile={data?.profile}/>
    {row.estimate && <p>{row.estimate.model.derived ? "Derived from FanDuel ALT Over" : "Estimated from milestones"} · Not a posted price.
      {" "}Fair {row.side} {row.tpLine} @ {odds(row.fair)} · Value {signed(row.value,2)}%</p>}
    <div className="p2-actions">
      {(row.tpUrl || data?.tpUrl) && <a href={tipicoUrl(row.tpUrl || data.tpUrl,row.player)} target="_blank" rel="noreferrer">Tipico {row.tpLine!=null ? "MAIN · "+row.tpLine : "game"} ↗</a>}
      {row.kind && !row.model && !row.archived && <Share board={board} row={row}/>}
    </div>
    {row.kind && !row.archived && <p>Detected {precise(row.firstAt)} · Last change {precise(row.changedAt)}</p>}
    {row.kind && !row.archived && !row.model && (board.mobile ? <Capture row={row} done={uploaded}/> : <p>Open this result on a smartphone to attach an original screenshot or screen recording.</p>)}
    {row.fdGame && row.playerKey && <a href={'/tipico-phase-2?'+new URLSearchParams({
      view:'history',game:row.fdGame,playerKey:row.playerKey,side:row.side??'both',market:'points'
    })}>Full History · Line &amp; odds chart ↗</a>}
    <MarketHistory row={row} board={board} main={data?.timeline}>
    {data?.timeline?.length>0 && <p>Latest observed: {data.timeline.at(-1).fdLine} · Over {odds(data.timeline.at(-1).over)} · Under {odds(data.timeline.at(-1).under)}</p>}
    {error || (data?.timeline ?? data?.moves)?.map(m => <Move key={m.key} m={m} now={now}/>)}
    {data?.timeline?.length===0 && <p>No recorded pre-match quotes.</p>}
    </MarketHistory>
    {data?.estimates.length>0 && <ForecastHistory records={data.estimates.slice().reverse()}/>}
  </dialog>;
}

export default function Phase2(props) {
  if(params.get('view')==='history' && params.has('game') && params.has('playerKey'))
    return <Suspense fallback={<p role="status">Loading history…</p>}><FullHistory params={params}/></Suspense>;
  return <Board {...props}/>;
}

function Board({allowed,me}) {
  const [board,setBoard] = useState(null);
  const [view,setView] = useState(Object.hasOwn(tabs,params.get("view")) ? params.get("view") : "feed");
  const [filter,setFilter]=useState("all");
  const [activity,setActivity]=useState("all");
  const [actionError,setActionError]=useState("");
  const [pending,setPending]=useState(false);
  const [settings,setSettings] = useState(false);
  const [query,setQuery] = useState(params.get("player") ?? "");
  const [field,setField] = useState("changedAt");
  const [direction,setDirection] = useState(-1);
  const [detail,setDetail] = useState(null);
  const [error,setError] = useState("");
  const [archive,setArchive] = useState(null);
  const [archiveBusy,setArchiveBusy] = useState(false);
  const [files,setFiles] = useState([]);
  const [limit,setLimit] = useState(40);
  const [now,setNow] = useState(Date.now());
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const data = await phase("/board");
      if (request !== sequence.current) return;
      setBoard(data);
      setError("");
    } catch (e) { if (request === sequence.current) setError(e.message); }
  }, []);
  useEffect(() => {
    const stream = new EventSource(phaseUrl("/events"));
    // Coalesce bursts instead of continually discarding a slow first response.
    let timer, dirty = false, busy = true, live = true;
    const done = () => {
      busy = false;
      if (dirty && live) schedule();
    };
    function schedule() {
      dirty = true;
      if (busy || timer || !live) return;
      timer = setTimeout(() => {
        timer = null;
        dirty = false;
        busy = true;
        load().finally(done);
      }, 200);
    }
    stream.onmessage = schedule;
    const fallback = setInterval(schedule,30000);
    load().finally(done);
    const tick = setInterval(() => setNow(Date.now()),1000);
    return () => { live = false; clearTimeout(timer); stream.close(); clearInterval(fallback); clearInterval(tick); };
  }, [load]);
  useEffect(() => {
    if (view !== "history") return;
    const controller = new AbortController();
    setArchiveBusy(true);
    const timer = setTimeout(async () => {
      try {
        const data = await phase("/history?"+new URLSearchParams({limit,q:query}),undefined,controller.signal);
        if (!controller.signal.aborted) setArchive({...data,query});
      } catch (e) {
        if (!controller.signal.aborted) setError(e.message);
      } finally {
        if (!controller.signal.aborted) setArchiveBusy(false);
      }
    },query ? 150 : 0);
    return ()=>{clearTimeout(timer);controller.abort();};
  }, [view,query,limit,board?.activity?.[0]?.key]);
  useEffect(() => {
    if (view === "media") phase("/media").then(setFiles).catch(e => setError(e.message));
  }, [view]);
  useEffect(() => { setLimit(40); }, [view,query,field,direction,filter,activity]);
  async function mutate(path,body) {
    if (pending) return;
    setPending(true);setActionError("");
    try { await phase(path,body);await load(); }
    catch(e) { setActionError(e.message); }
    finally {setPending(false);}
  }
  async function hide(r) {
    try { await phase("/hide", { key: r.key, hidden: !r.hidden, changedAt: r.changedAt }); await load(); }
    catch (e) { setError(e.message); }
  }
  if (!board) return <section className="p2"><p role="status">{error || "Loading pre-match markets…"}</p></section>;
  const active = r => (!r.start || Date.parse(r.start) > now) && (!r.expires || r.expires > now);
  const rows = board.rows.filter(active);
  const hidePlayer=(playerKey,hidden)=>mutate("/player-visibility",{playerKey,hidden});
  const hiddenPlayers = (board.hiddenPlayers ?? []).map(p=>({key:"player:"+p.player_key, playerKey:p.player_key,player:p.player,hiddenPlayer:true}));
  const count = k => new Set(rows.filter(r => r.kind === "main" && r[k]).map(r => r[k]+":"+r.playerKey)).size;
  const paused = (board.paused ?? []).filter(r=>r.expires>now);
  const pausedMatches = paused.filter(r=>match(r,query));
  const moves = board.moves.filter(active);
  const toggle = r=>mutate("/watch",{action:board.watch.some(w=>w.player_key===r.playerKey)?"remove":"add",playerKey:r.playerKey});
  const star = r=>mutate("/favorites",{action:board.favorites.some(f=>f.bet===r.bet)?"remove":"add",bet:r.bet,key:r.key,changedAt:r.changedAt});
  const openWatch=(r,name)=>{if (r) setDetail(r); else {setQuery(name);setView("history");}};
  const categories = { all:rows.filter(r=>r.relevant && !r.hidden),
    below:rows.filter(r=>!r.hidden && !r.relevant && r.value!=null && !r.superseded) };
  categories.different=rows.filter(r=>!r.hidden && !r.superseded && r.mainDiff &&
    (r.mainDiff>0 ? r.side==="under" : r.side==="over"));
  categories.equal=categories.all.filter(r=>r.equal && !r.model);
  const activityList = activity==="publication" ? board.publications.filter(active) : (activity==="movement" ? moves : board.activity.filter(active)).filter(m=>activity==="all" || activity==="movement" || m.type===activity);
  const allTabs = board.premium ? {...tabs,premium:"Premium"} : tabs;
  const lists = { feed: categories.all, main: rows.filter(r => r.kind === "main" && !r.hidden),
    hidden: [...hiddenPlayers,...rows.filter(r=>r.hidden)], moves:activityList, history: archive?.query===query ? archive.items : [], media: files, favorite:board.favorites, watch:board.watch,
    premium:board.premium?.rows.filter(active) ?? [], accuracy:[], models:[] };
  const items = view==="history" ? lists.history : (view==="feed" ? categories[filter] : lists[view]).filter(r => match(r.snapshot ?? r,query));
  const quotes = ["feed","main","hidden","premium"].includes(view);
  const total = view==="history" && archive?.query===query ? archive.total : items.length;
  if (quotes) items.sort(orderBy(field==="ev" ? "value" : field==="lineDiff" ? "mainDiff" : field,direction));
  const latest = moves[0];
  const currentDetail = detail?.kind && !detail.archived
    ? rows.find(r=>r.key===detail.key && (view==="main" || !r.superseded) && (!detail.bet || r.bet===detail.bet))
      ?? rows.find(r=>detail.bet && r.bet===detail.bet && !r.superseded && (r.equal || r.estimate))
    : null;
  return <section className="p2">
    <div className="p2-line">
      <div><div className="p2-eyebrow">PHASE 2 &nbsp; / &nbsp; NBA PLAYER POINTS</div>
        <h2>FanDuel <span>vs</span> Tipico</h2></div>
      <div className="p2-actions">
        <small>Synced {date(board.now)}</small>
        <button onClick={load}>Refresh</button>
        <button aria-expanded={settings} onClick={() => setSettings(!settings)}>Alerts & rules</button>
      </div>
    </div>
    {actionError && <p role="alert" className="p2-red">{actionError}</p>}
    {error && <p className="p2-red" role="alert">Refresh failed · {error}</p>}
    {settings && <Settings board={board} reload={load}/>}
    <Health data={board.health} now={now}/>
    {paused.length>0 && view!=="main" && <button type="button" className="p2-paused-link"
      onClick={()=>{setQuery(""); setView("main");}}>FanDuel · Paused markets ({paused.length}) · View details</button>}
    <div className="p2-summary">
      <div><small>FanDuel players</small><strong>{count("fdGame")}</strong></div>
      <div><small>Tipico players</small><strong>{count("tpGame")}</strong></div>
      <button onClick={() => {setActivity("movement");setView("moves");}} className="p2-latest"><small>Latest FanDuel move ↗</small>
        {latest ? <strong>{latest.player} · {latest.previous} → {latest.fdLine} <span>{signed(latest.lineDiff)}</span> · {elapsed(latest.changedAt,now)} ago</strong>
          : <strong>Watching for line changes</strong>}</button>
    </div>
    <div className="p2-tabs">{Object.entries(allTabs).map(([key,label]) =>
      <button key={key} aria-pressed={view === key} onClick={() => setView(key)}>{label}
        {!["history","media","accuracy","models"].includes(key) && <span>{lists[key].length}</span>}</button>)}</div>
    {hiddenPlayers.length>0 && view!=="hidden" && view!=="models" && <div className="p2-restore" aria-label="Hidden players">
      {hiddenPlayers.map(p=><button key={p.key} onClick={()=>hidePlayer(p.playerKey,false)}>Show {p.player}</button>)}
    </div>}
    {view==="feed" && <div className="p2-filters">
      {Object.entries(filters).map(([key,title])=><button key={key} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{title} · {categories[key].length}</button>)}
    </div>}
    {view==="moves" && <div className="p2-filters">{Object.entries({all:"All activity",publication:"First seen",movement:"Line moves",fdodds:"Odds only"}).map(([key,title])=>
      <button key={key} aria-pressed={activity===key} onClick={()=>setActivity(key)}>{title}</button>)}</div>}
    {view!=="accuracy" && view!=="models" && <div className="p2-toolbar">
      <input aria-label="Search player or game" placeholder="Search player or game" value={query} onChange={e => setQuery(e.target.value)}/>
      {quotes && <div className="p2-actions">
        <select aria-label="Sort results" value={field} onChange={e => {setField(e.target.value); setDirection(e.target.value === "start" ? 1 : -1);}}>
          {Object.entries(sorts).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button aria-label="Reverse sort" onClick={() => setDirection(-direction)}>{direction > 0 ? "↑" : "↓"}</button>
      </div>}
      <small>{total} results · Local time unless marked UTC</small>
    </div>}
    {quotes && <div className="p2-note">
      {view === "main" ? "Both sides of every main line, including unmatched prices. " : view === "hidden" ?
        "Hidden players stay hidden until restored. Individual hidden prices return when either quote changes. " :
        view==="premium" ? "Premium · Minimum "+board.premium?.rules.minimum+"% · Margin "+board.premium?.rules.margin+"%. " :
        filter==="different" ? "Original MAIN differences, including values below your minimum. " :
        filter==="below" ? "Outside the regular feed. Save a bet here to track it independently. " :
        "Lower: Over. Higher: Under. Posted and estimated values: minimum +"+board.rules.minimum+"% · Margin "+board.rules.margin+"%. "}
      Δ compares original MAIN lines. Estimates use the exact Tipico line.
    </div>}
    {view === "main" && pausedMatches.length > 0 && <details className="p2-paused" open>
      <summary>FanDuel · Temporarily unavailable ({pausedMatches.length})</summary>
      <p>FanDuel lists these players without a price on the indicated side. Paused prices are excluded from comparisons and alerts.</p>
      {pausedMatches.map(r=><div key={r.fdGame+":"+r.playerKey}>
        <strong>{r.player}</strong> · {r.side} · {r.game}
      </div>)}
    </details>}
    {view === "moves" && <p>Recent observed publications, line moves and odds changes, newest first. Open History for the full sequence.</p>}
    {view === "history" && <p>Last recorded main line per player and game. Open History for the complete pre-match sequence.</p>}
    {view === "media" && <p>Private originals linked to your quotes. Use Details on a smartphone to add evidence.</p>}
    {["favorite","watch"].includes(view) && <p>Enable the item and its notification category in Alerts &amp; rules or Telegram. Favorites track one exact Tipico line. A blank threshold alerts on any change.</p>}
    <div className="p2-list">
      {view==="accuracy" && <Accuracy/>}
      {view==="models" && <Suspense fallback={<p className="p2-empty">Loading experiment…</p>}>
        <ModelComparison key={String(canAccess(me,RESEARCH))} admin={board.admin} account={me.name} extended={canAccess(me,RESEARCH)}/>
      </Suspense>}
      {view==="history" && archiveBusy && <p role="status" className="p2-empty">Loading history…</p>}
      {view!=="accuracy" && view!=="models" && !(view==="history" && archiveBusy) && !items.length && !(view==="main" && pausedMatches.length) && <div className="p2-empty">{query ? "No matches for this search." : "No " + (allTabs[view] || view).toLowerCase() + " to show."}
        {view === "feed" && !query && <p>Check All main lines for unpaired prices. FanDuel moves do not require Tipico.</p>}</div>}
      {view === "media" ? <Evidence board={board} files={items.slice(0,limit)}/> : items.slice(0,limit).map(r =>
        r.hiddenPlayer ? <div className="p2-line p2-item" key={r.key}><strong>{r.player}</strong>
          <button onClick={()=>hidePlayer(r.playerKey,false)}>Show player</button></div> :
        view==="watch" ? <WatchRow key={r.player_key} item={r} players={board.players} open={openWatch} mutate={mutate} now={now}/> :
        view==="favorite" ? <Favorite key={r.bet} item={r} mutate={mutate} now={now} open={setDetail}/> :
        quotes ? <Card canTrack={allowed.some(p=>p.id===TRACKER)} key={r.key} row={r} toggle={toggle} star={star} board={board} now={now} hide={hide} hidePlayer={hidePlayer} open={setDetail}/> :
        <Move key={r.key} m={r} now={now} open={setDetail} current={view==="history"} toggle={toggle} watch={board.watch.some(w=>w.player_key===r.playerKey)}/>)}
    </div>
    {total > limit && <button className="p2-more" disabled={view==="history" && archiveBusy} onClick={() => setLimit(limit+40)}>Show more · {total-limit} left</button>}
    {detail && <Details now={now} row={currentDetail ?? detail} board={board} close={() => setDetail(null)}
      uploaded={() => {setDetail(null);setQuery("");setView("media");}}/>}
  </section>;
}
