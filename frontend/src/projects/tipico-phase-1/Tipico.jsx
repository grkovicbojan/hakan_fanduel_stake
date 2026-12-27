import "./tipico.css";
import { useEffect, useState } from "react";
import DataTable from "../../common/DataTable.jsx";
import { listHealth } from "../../common/tipicoHealth.js";
import { api } from "./api.js";

// FanDuel compared with Tipico by line (client requirements, December 2026).
const BOOK = "tipico";
const BOOK_NAME = "Tipico";
const REFRESH_MS = 15_000;

const odds = (v) => (v == null ? "–" : Number(v).toFixed(4));
const signed = (v, digits) => (v == null ? "–" : `${v > 0 ? "+" : ""}${Number(v).toFixed(digits)}`);
const when = (v) => (v ? new Date(v).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "–");
const ago = (v) => {
  if (!v) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(v).getTime()) / 1000));
  if (s < 90) return `${s} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};
const opening = (r) => (r.openingLine == null ? "–" : r.openingCaptured ? `${r.openingLine}` : `${r.openingLine} (first recorded)`);
const ms = (v) => (v ? new Date(v).getTime() : null);

export default function Tipico() {
  const [view, setView] = useState("compare");
  const [status, setStatus] = useState(null);
  const [history, setHistory] = useState(null);

  useEffect(() => {
    let alive = true;
    const load = () => api.getLinesStatus().then((s) => alive && setStatus(s)).catch(() => {if (alive) setStatus(null);});
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const book = (name) => status?.books?.find((b) => b.book === name);
  const fd = book("fanduel");
  const tp = book(BOOK);
  const list = listHealth(status?.tipicoList, Date.now());

  return (
    <section>
      <h2>FanDuel vs {BOOK_NAME}</h2>
      <div className="stats">
        <Stat name="FanDuel" s={fd} empty="no pages yet" />
        <Stat name={BOOK_NAME} s={tp} empty="no data yet" list={list} />
      </div>
      {status?.reviews?.length>0 && <div className="banner warn" role="status">
        Unverified player lines excluded from comparisons
        {status.reviews.map(r=><div key={r.game_name+r.player_key}>{r.game_name} · {r.player_key} · Tipico {r.observed} · FanDuel {r.reference_line ?? "unavailable"}</div>)}
      </div>}
      {list && (list.problem || !tp?.lines_now) && <p className={list.problem ? "banner warn" : "muted"} role="status">
        <strong>{list.label}</strong> · Tipico list checked {ago(status.tipicoList.checkedAt)} · {list.detail}.
        {list.waiting && " Live games are excluded. New games are checked automatically."}
      </p>}
      {tp && tp.lines_now === 0 && (
        <p className="muted">
          No active Tipico main lines. {tp.last_price_at
            ? "Last main price received " + when(tp.last_price_at) + " (local time)."
            : "No main price has been recorded yet."}{!list && " A page check can succeed without finding a main line."}
        </p>
      )}
      <div className="segmented">
        <button type="button" className={view === "compare" ? "active" : ""} onClick={() => setView("compare")}>
          Comparisons
        </button>
        <button type="button" className={view === "mainlines" ? "active" : ""} onClick={() => setView("mainlines")}>
          FanDuel line history
        </button>
      </div>
      {view === "compare" ? <Comparisons onHistory={setHistory} /> : <Mainlines onHistory={setHistory} />}
      {history && <HistoryModal item={history} onClose={() => setHistory(null)} />}
    </section>
  );
}

function Stat({ name, s, empty, list }) {
  const live = s && s.lines_now>0 && Date.now() - new Date(s.last_price_at).getTime() < 10 * 60_000;
  return (
    <div className="stat">
      <span className={`status-dot ${live ? "status-dot--ok" : list?.waiting ? "status-dot--waiting" : "status-dot--stale"}`} aria-hidden />
      <b>{name}</b>
      <span className="muted">
        {s ? `${s.games_now} games · ${s.lines_now} main prices · last price ${ago(s.last_price_at)}` : empty}
      </span>
    </div>
  );
}

const diffClass = (v) => (v > 0 ? "num pos" : v < 0 ? "num neg" : "num");

function Comparisons({ onHistory }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive=true, pending=false;
    const load = async () => {
      if (pending) return;
      pending=true;
      try {
        const result=await api.getLinesCompare(BOOK);
        if (alive) {setData(result);setError("");}
      } catch(e) {
        if (alive) {setData(null);setError(e.message);}
      } finally {pending=false;}
    };
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const rows = data?.rows ?? [];
  const columns = [
    { key: "player", label: "Player" },
    { key: "side", label: "Side", text: (r) => r.side === "over" ? "Over" : "Under" },
    { key: "fdLine", label: "FanDuel line", className: () => "num" },
    { key: "otherLine", label: "Tipico line", className: () => "num" },
    { key: "lineDiff", label: "Line diff", className: () => "num line-gap", text: (r) => signed(r.lineDiff, 1) },
    { key: "fdOdds", label: "FanDuel odds", className: () => "num", text: (r) => odds(r.fdOdds) },
    { key: "otherOdds", label: "Tipico odds", className: () => "num", text: (r) => odds(r.otherOdds) },
    { key: "game", label: "Game" },
    { key: "startTime", label: "Start", value: (r) => ms(r.startTime), text: (r) => when(r.startTime) },
    { key: "checkedAt", label: "Checked", value: (r) => ms(r.checkedAt), text: (r) => when(r.checkedAt) },
    {
      key: "history",
      label: "",
      sort: false,
      filter: false,
      render: (r) => r.mainlineEntries > 0 && (
        <button type="button" className="linklike" onClick={() => onHistory(r)}>History</button>
      )
    }
  ];

  return (
    <>
      {error && <p className="error-text">Could not load: {error}</p>}
      <DataTable
        rows={rows}
        rowKey={(r) => [r.fdGameId, r.otherGameId, r.playerKey, r.otherPlayerKey, r.side].join("|")}
        columns={columns}
        noun="results"
        pageSize={50}
        empty={error ? "Comparison unavailable." : !data ? "Loading…" :
          "No different main lines found for matching players in upcoming games."}
        toolbar={
          <>
            <strong>Player Points · Main lines only</strong>
            <span className="muted">Tipico lower → Over · Tipico higher → Under</span>
            {data && <span className="muted">Updated {ago(data.generatedAt)}</span>}
          </>
        }
      />
      <p className="muted small">
        Line diff = Tipico − FanDuel. Equal lines are excluded. Both books’ odds are shown for the selected side,
        even when the odds are equal.
      </p>
    </>
  );
}

function Mainlines({ onHistory }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .getLinesMainlines()
        .then((d) => alive && (setData(d), setError("")))
        .catch((e) => alive && setError(e.message));
    load();
    const t = setInterval(load, REFRESH_MS * 2);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const columns = [
    { key: "game", label: "Game" },
    { key: "startTime", label: "Start", value: (r) => ms(r.startTime), text: (r) => when(r.startTime) },
    { key: "player", label: "Player" },
    { key: "openingLine", label: "Opening line", className: () => "num", text: (r) => opening(r) },
    { key: "currentMainline", label: "Current main line", className: () => "num" },
    // Sorted by size, so the biggest moves (up or down) come first.
    {
      key: "movement",
      label: "Total movement",
      value: (r) => Math.abs(r.movement),
      className: (r) => diffClass(r.movement),
      text: (r) => signed(r.movement, 1)
    },
    { key: "entries", label: "Line changes", value: (r) => r.entries - 1 },
    { key: "lastChangeAt", label: "Last change", value: (r) => ms(r.lastChangeAt), text: (r) => when(r.lastChangeAt) },
    {
      key: "history",
      label: "",
      sort: false,
      filter: false,
      render: (r) => (
        <button type="button" className="linklike" onClick={() => onHistory(r)}>
          History
        </button>
      )
    }
  ];

  return (
    <>
      {error && <p>Could not load: {error}</p>}
      <DataTable
        rows={data?.rows ?? []}
        rowKey={(r) => `${r.fdGameId}|${r.playerKey}`}
        columns={columns}
        noun="players"
        pageSize={50}
        initialSort={{ key: "movement", dir: -1 }}
        empty={data ? "No FanDuel main lines in the last 2 days." : "Loading…"}
        toolbar={<span className="muted">FanDuel Player Points main lines, games seen in the last 2 days</span>}
      />
      <p className="muted small">
        "First recorded" means the line was already on FanDuel when this tool first saw the game, so the real opening line is
        not known. A line is the opening line only when the tool saw it appear.
      </p>
    </>
  );
}

function HistoryModal({ item, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api
      .getLinesHistory(item.fdGameId, item.playerKey)
      .then((d) => setRows(d.rows))
      .catch((e) => setError(e.message));
  }, [item]);

  const first = rows?.[0];
  const last = rows?.[rows.length - 1];
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel modal-wide" onClick={(e) => e.stopPropagation()}>
        <h3>
          {item.player} · Player Points · FanDuel
        </h3>
        <p className="muted">{item.game}</p>
        {error && <p>Could not load: {error}</p>}
        {first && (
          <p>
            {first.is_opening ? "Opening line" : "First recorded line"}: <b>{first.line}</b> · Current main line: <b>{last.line}</b> ·
            Total movement: <b>{signed(last.line - first.line, 1)}</b>
          </p>
        )}
        <DataTable
          rows={(rows ?? []).map((r, i) => ({ ...r, n: i, change: i === 0 ? null : r.line - rows[i - 1].line }))}
          rowKey={(r) => r.n}
          noun="line changes"
          pageSize={10}
          empty={rows ? "No history yet." : "Loading…"}
          columns={[
            {
              key: "at",
              label: "Time",
              value: (r) => ms(r.at),
              text: (r) => `${new Date(r.at).toLocaleString("en-US")}${r.n === 0 ? ` · ${r.is_opening ? "opening" : "first recorded"}` : ""}`
            },
            { key: "line", label: "Line" },
            { key: "change", label: "Change", text: (r) => signed(r.change, 1) },
            { key: "over_odds", label: "Over odds", text: (r) => odds(r.over_odds) },
            { key: "under_odds", label: "Under odds", text: (r) => odds(r.under_odds) }
          ]}
        />
        <div className="row">
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
