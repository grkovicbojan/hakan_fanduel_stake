import { useCallback, useEffect, useRef, useState } from "react";
import { phase, phaseUrl } from "./api.js";
import { PlayerFinder } from "./PlayerFinder.jsx";
import { playerUrl } from "./fanduel.js";
import { Capture, Evidence, Settings, Share } from "./Settings.jsx";
import { date, elapsed, odds, orderBy, precise, signed } from "./tools.js";
import "./phase2.css";

const tabs = { feed: "Comparisons", main: "All main lines", moves: "FanDuel moves", history: "History", hidden: "Hidden", media: "Evidence" };
const sorts = { changedAt: "Last update", firstAt: "First detected", start: "Game start", lineDiff: "Line gap", oddsDiff: "Odds gap", ev: "EV %" };
const params = new URLSearchParams(location.search);
const match = (r,q) => [r.game,r.player,r.side].join(" ").toLowerCase().includes(q.toLowerCase().trim());

function Quote({ label, line, price, href, red, source }) {
  return <div className="p2-quote">
    <small>{href ? <a href={href} target="_blank" rel="noreferrer">{label} ↗</a> : label}</small>
    {source && <b className={"fd-type " + source.toLowerCase()}>{source}</b>}
    <strong className={red ? "p2-red" : ""}>{line ?? "—"}</strong>
    <span>{odds(price)}</span>
  </div>;
}

function Card({ row: r, board, now, hide, open }) {
  const recent = now - Date.parse(r.changedAt) < 300000;
  const badge = r.changedAt === r.firstAt ? "New" : "Updated";
  const red = Boolean(r.lineDiff);
  const ev = r.ev == null ? null : Number(r.ev.toFixed(2));
  return <article className="p2-result">
    <div className="p2-name">
      <div className="p2-tags">
        <span>{r.model ? "Estimated ALT · Not posted" : r.kind === "alt" ? "FD ALT" : "Main"} · {r.side}</span>
        {recent && <b className={badge === "New" ? "p2-new" : "p2-updated"}>{badge}</b>}
      </div>
      <strong>{r.player}</strong><small>{r.game}</small>
      <small title={r.start && precise(r.start)}>Starts {date(r.start)}</small>
    </div>
    <div className="p2-prices">
      <Quote label="FanDuel" line={r.fdLine} price={r.fdOdds} href={r.model ? null : playerUrl(r) ?? r.fdUrl} source={r.fdGame && (r.model ? "Model" : r.kind === "alt" ? "ALT" : "Main")} red={red}/>
      <Quote label="Tipico" line={r.tpLine} price={r.tpOdds} href={r.tpUrl} source={r.tpGame && "Main"} red={red}/>
      <div className="p2-quote"><small>{r.model ? "Est. fair" : "Fair FD"}</small>
        <strong>{odds(r.fair)}</strong><span>{r.model ? "Model" : "× 1.07"}</span></div>
      <div className="p2-quote"><small>{r.model ? "Est. EV" : "EV"}</small>
        <strong className={ev > 0 ? "p2-green" : ev < 0 ? "p2-red" : ""}>{ev == null ? "—" : signed(ev,2)+"%"}</strong>
        <span className={red ? "p2-red" : ""}>{red ? "Δ " + signed(r.lineDiff) : r.lineDiff === 0 ? "Same line" : "Unpaired"}</span>
      </div>
    </div>
    <div className="p2-dates">
      <small title={precise(r.firstAt)}>First · {date(r.firstAt)}</small>
      <small title={precise(r.changedAt)}>Update · {date(r.changedAt)}</small>
      <small>Available · {elapsed(r.availableAt, now)}{r.oddsDiff != null && " · Odds Δ " + signed(r.oddsDiff,4)}</small>
    </div>
    <div className="p2-actions">
      <button onClick={() => hide(r)}>{r.hidden ? "Restore" : "Hide"}</button>
      <button onClick={() => open(r)}>Details</button>
    </div>
    {r.kind === "alt" && <div className="p2-model">FanDuel main {r.reference} → Tipico {r.tpLine}
      {r.model && " · Estimate only, not a posted price · Fair sensitivity " + odds(r.model.low) + "–" + odds(r.model.high) +
        " · " + r.model.samples + " milestones"}</div>}
  </article>;
}

function Move({ m, open }) {
  return <div className="p2-move">
    <div><strong>{m.player}</strong><small>{m.game}</small></div>
    <div><strong>{m.previous == null ? "First seen" : m.previous} → {m.fdLine} <span className="p2-red">{m.previous != null && signed(m.lineDiff)}</span></strong>
      <small>Over {odds(m.over)} · Under {odds(m.under)}</small></div>
    <small>{precise(m.changedAt)}</small>
    {open && <button onClick={() => open(m)}>History</button>}
  </div>;
}

function Details({ row, board, close, uploaded }) {
  const dialog = useRef();
  const [data,setData] = useState(null);
  const [error,setError] = useState("");
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    if (row.fdGame) phase("/history?" + new URLSearchParams({ game: row.fdGame, player: row.playerKey }))
      .then(setData).catch(e => setError(e.message));
    return () => el.close();
  }, [row]);
  return <dialog ref={dialog} className="p2-dialog" onCancel={close}>
    <div className="p2-line"><h3>{row.player} · Player Points</h3><button onClick={close}>Close</button></div>
    <p>{row.game} · {date(row.start)}</p>
    <PlayerFinder row={row} prices={data?.prices} />
    <div className="p2-actions">
      {row.tpUrl && <a href={row.tpUrl} target="_blank" rel="noreferrer">Tipico MAIN · {row.tpLine} ↗</a>}
      {row.kind && <Share board={board} row={row}/>}
    </div>
    {row.kind && <p>Detected {precise(row.firstAt)} · Last change {precise(row.changedAt)}</p>}
    {row.kind && !row.model && (board.mobile ? <Capture row={row} done={uploaded}/> : <p>Open this result on a smartphone to attach an original screenshot or screen recording.</p>)}
    {row.fdGame && <h4>FanDuel main line · Earliest first</h4>}
    {error || data?.moves.map(m => <Move key={m.key} m={m}/>)}
    {data?.estimates.length > 0 && <><h4>Estimate checks · Adjusted prices</h4>
      <small>Difference = estimate minus the later FanDuel ALT price × 1.07. Positive means the estimate was higher.</small>
      {data.estimates.map((e,i) => <p key={i}>{date(e.predicted_at)} · {e.prediction.side} {e.prediction.fdLine} · Estimated {odds(e.prediction.fair)}
        {e.actual_fair ? " → Actual adjusted " + odds(e.actual_fair) + " · Difference " + signed(e.prediction.fair-e.actual_fair,4) + " · " + date(e.resolved_at) : " · Awaiting ALT"}</p>)}</>}
  </dialog>;
}

export default function Phase2() {
  const [board,setBoard] = useState(null);
  const [view,setView] = useState(params.get("view") === "moves" ? "moves" : "feed");
  const [settings,setSettings] = useState(false);
  const [query,setQuery] = useState(params.get("player") ?? "");
  const [field,setField] = useState("changedAt");
  const [direction,setDirection] = useState(-1);
  const [detail,setDetail] = useState(null);
  const [error,setError] = useState("");
  const [archive,setArchive] = useState([]);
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
    load();
    const stream = new EventSource(phaseUrl("/events"));
    stream.onmessage = load;
    const fallback = setInterval(load,30000);
    const tick = setInterval(() => setNow(Date.now()),1000);
    return () => { stream.close(); clearInterval(fallback); clearInterval(tick); };
  }, [load]);
  useEffect(() => {
    if (view === "history") phase("/history").then(setArchive).catch(e => setError(e.message));
  }, [view,board?.moves[0]?.key]);
  useEffect(() => {
    if (view === "media") phase("/media").then(setFiles).catch(e => setError(e.message));
  }, [view]);
  useEffect(() => { setLimit(40); }, [view,query,field,direction]);
  async function hide(r) {
    try { await phase("/hide", { key: r.key, hidden: !r.hidden, changedAt: r.changedAt }); await load(); }
    catch (e) { setError(e.message); }
  }
  if (!board) return <section className="p2"><p role="status">{error || "Loading pre-match markets…"}</p></section>;
  const active = r => (!r.start || Date.parse(r.start) > now) && (!r.expires || r.expires > now);
  const rows = board.rows.filter(active);
  const count = k => new Set(rows.filter(r => r.kind === "main" && r[k]).map(r => r[k]+":"+r.playerKey)).size;
  const moves = board.moves.filter(active);
  const lists = { feed: rows.filter(r => r.relevant && !r.hidden), main: rows.filter(r => r.kind === "main" && !r.hidden),
    hidden: rows.filter(r => r.hidden), moves, history: archive, media: files };
  const items = lists[view].filter(r => match(r.snapshot ?? r,query));
  const quotes = ["feed","main","hidden"].includes(view);
  if (quotes) items.sort(orderBy(field,direction));
  const latest = moves[0];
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
    {error && <p className="p2-red" role="alert">Refresh failed · {error}</p>}
    {settings && <Settings board={board} reload={load}/>}
    <div className="p2-summary">
      <div><small>FanDuel players</small><strong>{count("fdGame")}</strong></div>
      <div><small>Tipico players</small><strong>{count("tpGame")}</strong></div>
      <button onClick={() => setView("moves")} className="p2-latest"><small>Latest FanDuel move ↗</small>
        {latest ? <strong>{latest.player} · {latest.previous} → {latest.fdLine} <span>{signed(latest.lineDiff)}</span> · {elapsed(latest.changedAt,now)} ago</strong>
          : <strong>Watching for line changes</strong>}</button>
    </div>
    <div className="p2-tabs">{Object.entries(tabs).map(([key,label]) =>
      <button key={key} aria-pressed={view === key} onClick={() => setView(key)}>{label}
        {!["history","media"].includes(key) && <span>{lists[key].length}</span>}</button>)}</div>
    <div className="p2-toolbar">
      <input aria-label="Search player or game" placeholder="Search player or game" value={query} onChange={e => setQuery(e.target.value)}/>
      {quotes && <div className="p2-actions">
        <select aria-label="Sort results" value={field} onChange={e => {setField(e.target.value); setDirection(e.target.value === "start" ? 1 : -1);}}>
          {Object.entries(sorts).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button aria-label="Reverse sort" onClick={() => setDirection(-direction)}>{direction > 0 ? "↑" : "↓"}</button>
      </div>}
      <small>{items.length} results · Local time unless marked UTC</small>
    </div>
    {quotes && <div className="p2-note">
      {view === "main" ? "Both sides of every main line, including unmatched prices. " : view === "hidden" ?
        "Hidden prices remain monitored and return when either quote changes. " :
        "Lower Tipico line: Over. Higher: Under. Equal main lines: better Tipico price only. "}
      {board.confirmed ? "EV is estimated for matching lines only." : "EV pending settlement verification in Alerts & rules."}
    </div>}
    {view === "moves" && <p>Latest 100 pre-match moves for monitored games, newest first. Open History for all changes, including completed games.</p>}
    {view === "history" && <p>Last recorded main line per player and game. Open History for the complete pre-match sequence.</p>}
    {view === "media" && <p>Private originals linked to your quotes. Use Details on a smartphone to add evidence.</p>}
    <div className="p2-list">
      {!items.length && <div className="p2-empty">{query ? "No matches for this search." : "No " + tabs[view].toLowerCase() + " to show."}
        {view === "feed" && !query && <p>Check All main lines for unpaired prices. FanDuel moves do not require Tipico.</p>}</div>}
      {view === "media" ? <Evidence board={board} files={items.slice(0,limit)}/> : items.slice(0,limit).map(r =>
        quotes ? <Card key={r.key} row={r} board={board} now={now} hide={hide} open={setDetail}/> :
        <Move key={r.key} m={r} open={setDetail}/>)}
    </div>
    {items.length > limit && <button className="p2-more" onClick={() => setLimit(limit+40)}>Show more · {items.length-limit} left</button>}
    {detail && <Details row={detail} board={board} close={() => setDetail(null)}
      uploaded={() => {setDetail(null);setQuery("");setView("media");}}/>}
  </section>;
}
