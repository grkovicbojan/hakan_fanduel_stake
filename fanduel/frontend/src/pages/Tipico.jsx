import { useEffect, useMemo, useState } from "react";
import DataTable from "../components/DataTable.jsx";
import { api } from "../lib/api.js";
import { MIN_ODDS_GAP, passesOddsGap } from "../lib/oddsGap.js";

// FanDuel compared with Tipico by line (client requirements, December 2026).
const BOOK = "tipico";
const BOOK_NAME = "Tipico";
const REFRESH_MS = 15_000;

const odds = (v) => (v == null ? "–" : Number(v).toFixed(4));
const signed = (v, digits) => (v == null ? "–" : `${v > 0 ? "+" : ""}${Number(v).toFixed(digits)}`);
const when = (v) => (v ? new Date(v).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "–");
const ago = (v) => {
  if (!v) return "never";
  const s = Math.round((Date.now() - new Date(v).getTime()) / 1000);
  if (s < 90) return `${s} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};
const side = (s) => (s === "yes" ? "Yes" : s === "over" ? "Over" : "Under");
const opening = (r) => (r.openingLine == null ? "–" : r.openingCaptured ? `${r.openingLine}` : `${r.openingLine} (first recorded)`);
const ms = (v) => (v ? new Date(v).getTime() : null);
const isPoints = (r) => r.market === "Player Points";
const sourceLabels = { main: "Main", alt: "Alt", milestone: "Milestone" };
const oddsType = (r) => {
  if (r.fdCalculated) return "Calculated Odds";
  const source = sourceLabels[r.fdSource];
  return source ? `Original · ${source}` : "Original";
};

export default function Tipico() {
  const [view, setView] = useState("compare");
  const [status, setStatus] = useState(null);
  const [history, setHistory] = useState(null);

  useEffect(() => {
    let alive = true;
    const load = () => api.getLinesStatus().then((s) => alive && setStatus(s)).catch(() => {});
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

  return (
    <section>
      <h2>FanDuel vs {BOOK_NAME}</h2>
      <div className="stats">
        <Stat name="FanDuel" s={fd} empty="no pages yet" />
        <Stat name={BOOK_NAME} s={tp} empty="no data yet" />
      </div>
      {tp && tp.lines_now === 0 && (
        <p className="muted">
          No active Tipico player prices. {tp.last_price_at
            ? "Last player price received " + when(tp.last_price_at) + " (local time)."
            : "No player price has been recorded yet."} A page check can succeed without finding player prices.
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

function Stat({ name, s, empty }) {
  const live = s && Date.now() - new Date(s.last_page_at).getTime() < 10 * 60_000;
  return (
    <div className="stat">
      <span className={`status-dot ${live ? "status-dot--ok" : "status-dot--stale"}`} aria-hidden />
      <b>{name}</b>
      <span className="muted">
        {s ? `${s.games_now} games · ${s.lines_now} lines now · last page ${ago(s.last_page_at)}` : empty}
      </span>
    </div>
  );
}

const diffClass = (v) => (v > 0 ? "num pos" : v < 0 ? "num neg" : "num");

function Comparisons({ onHistory }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [type, setType] = useState("all");
  const [market, setMarket] = useState("all");
  const [filterOddsGap, setFilterOddsGap] = useState(true);
  const [sameLineOnly, setSameLineOnly] = useState(true);
  const [mainLineOnly, setMainLineOnly] = useState(false);
  const pointsOnly = sameLineOnly || mainLineOnly;

  function changeLineOptions(same, main) {
    setSameLineOnly(same);
    setMainLineOnly(main);
    if ((same && type === "better") || type === "combo") setType("all");
    if (market !== "Player Points") setMarket("all");
    setData(null);
    setError("");
  }

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .getLinesCompare(BOOK, { sameLineOnly, mainLineOnly })
        .then((d) => alive && (setData(d), setError("")))
        .catch((e) => alive && setError(e.message));
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [sameLineOnly, mainLineOnly]);

  const rows = useMemo(
    () =>
      (data?.rows ?? []).filter(
        (r) =>
          (!filterOddsGap || passesOddsGap(r.oddsDiff)) &&
          (type === "all" ||
            (type === "better" && r.type.startsWith("better")) ||
            (type === "same" && r.type === "same_higher") ||
            (type === "combo" && r.type === "combo_higher")) &&
          (market === "all" || r.market === market)
      ),
    [data, type, market, filterOddsGap]
  );

  const columns = [
    { key: "game", label: "Game" },
    { key: "startTime", label: "Start", value: (r) => ms(r.startTime), text: (r) => when(r.startTime) },
    { key: "player", label: "Player" },
    { key: "market", label: "Market" },
    { key: "side", label: "Side", text: (r) => side(r.side) },
    { key: "fdLine", label: "FanDuel line", className: () => "num", text: (r) => r.fdLine ?? "–" },
    { key: "fdOdds", label: "FanDuel odds", className: () => "num", text: (r) => odds(r.fdOdds) },
    {
      key: "fdCalculated",
      label: "Odds type",
      text: oddsType,
      render: (r) => (r.fdCalculated ? <span className="badge badge--calc">Calculated Odds</span> : oddsType(r))
    },
    { key: "book", label: "Book", text: () => BOOK_NAME },
    { key: "otherLine", label: `${BOOK_NAME} line`, className: () => "num", text: (r) => r.otherLine ?? "–" },
    { key: "otherOdds", label: `${BOOK_NAME} odds`, className: () => "num", text: (r) => odds(r.otherOdds) },
    { key: "lineDiff", label: "Line diff", className: (r) => diffClass(r.lineDiff), text: (r) => signed(r.lineDiff, 1) },
    { key: "oddsDiff", label: "Odds diff", className: (r) => diffClass(r.oddsDiff), text: (r) => signed(r.oddsDiff, 4) },
    {
      key: "type",
      label: "Type",
      text: (r) => r.typeLabel,
      render: (r) => <span className={`badge badge--${r.type}`}>{r.typeLabel}</span>
    },
    { key: "updatedAt", label: "Last update", value: (r) => ms(r.updatedAt), text: (r) => when(r.updatedAt) },
    { key: "openingLine", label: "FD opening line", value: (r) => (isPoints(r) ? r.openingLine : null), text: (r) => (isPoints(r) ? opening(r) : "–") },
    {
      key: "currentMainline",
      label: "FD current main line",
      value: (r) => (isPoints(r) ? r.currentMainline : null),
      text: (r) => (isPoints(r) ? (r.currentMainline ?? "–") : "–")
    },
    {
      key: "movement",
      label: "Movement",
      className: () => "num",
      value: (r) => (isPoints(r) ? r.movement : null),
      text: (r) => (isPoints(r) ? signed(r.movement, 1) : "–")
    },
    {
      key: "history",
      label: "",
      sort: false,
      filter: false,
      render: (r) =>
        isPoints(r) &&
        r.mainlineEntries > 0 && (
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
        rows={rows}
        rowKey={(r) => [r.fdGameId, r.otherGameId, r.playerKey, r.otherPlayerKey, r.market, r.side, r.fdLine, r.otherLine].join("|")}
        columns={columns}
        noun="results"
        pageSize={50}
        empty={error ? "Comparison unavailable." : !data ? "Loading…" :
          "No pre-game comparisons match the current filters."}
        toolbar={
          <>
            <div className="line-options" role="group" aria-label="Line comparison">
              <label>
                <input type="checkbox" checked={sameLineOnly}
                  onChange={(e) => changeLineOptions(e.target.checked, mainLineOnly)} />
                Same line only
              </label>
              <label>
                <input type="checkbox" checked={mainLineOnly}
                  onChange={(e) => changeLineOptions(sameLineOnly, e.target.checked)} />
                FanDuel main line only
              </label>
              <label>
                <input type="checkbox" checked={filterOddsGap}
                  onChange={(e) => setFilterOddsGap(e.target.checked)} />
                Absolute odds difference ≥ {MIN_ODDS_GAP.toFixed(2)}
              </label>
            </div>
            <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Result type">
              <option value="all">All types</option>
              <option value="better" disabled={sameLineOnly}>Better line</option>
              <option value="same">Same line, higher odds</option>
              <option value="combo" disabled={pointsOnly}>Double / Triple Double, higher odds</option>
            </select>
            <select value={pointsOnly ? "Player Points" : market} disabled={pointsOnly}
              onChange={(e) => setMarket(e.target.value)} aria-label="Market">
              <option value="all">All markets</option>
              <option>Player Points</option>
              <option>Double Double</option>
              <option>Triple Double</option>
            </select>
            {data && <span className="muted">Updated {ago(data.generatedAt)}</span>}
          </>
        }
      />
      <p className="muted small">
        The odds filter shows prices at least {MIN_ODDS_GAP.toFixed(2)} apart in either direction. Uncheck it to see all
        prices matching your other filters. A better line means a lower Over or a higher Under.
        Calculated Odds are not FanDuel prices: they
        are estimated fair odds for a side FanDuel does not offer (FanDuel odds × 1.07, then fair ÷ (fair − 1), an assumed 7%
        margin). Odds are rounded to 4 decimals for display only.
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
