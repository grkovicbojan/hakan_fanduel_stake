import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api.js";

// FanDuel compared with Tipico by line (client requirements, December 2026).
const BOOK = "tipico";
const BOOK_NAME = "Tipico";
const REFRESH_MS = 15_000;
const PAGE_SIZE = 100;

const odds = (v) => (v == null ? "–" : Number(v).toFixed(4));
const signed = (v, digits) => (v == null ? "–" : `${v > 0 ? "+" : ""}${Number(v).toFixed(digits)}`);
const when = (v) => (v ? new Date(v).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "–");
const ago = (v) => {
  if (!v) return "never";
  const s = Math.round((Date.now() - new Date(v).getTime()) / 1000);
  if (s < 90) return `${s} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};
const side = (s) => (s === "yes" ? "Yes" : s === "over" ? "Over" : "Under");
const opening = (r) => (r.openingLine == null ? "–" : r.openingCaptured ? `${r.openingLine}` : `${r.openingLine} (first recorded)`);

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
  const [q, setQ] = useState("");
  const [type, setType] = useState("all");
  const [market, setMarket] = useState("all");
  const [page, setPage] = useState(1);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .getLinesCompare(BOOK)
        .then((d) => alive && (setData(d), setError("")))
        .catch((e) => alive && setError(e.message));
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const rows = useMemo(() => {
    const text = q.trim().toLowerCase();
    return (data?.rows ?? []).filter(
      (r) =>
        (type === "all" ||
          (type === "better" && r.type.startsWith("better")) ||
          (type === "same" && r.type === "same_higher") ||
          (type === "combo" && r.type === "combo_higher")) &&
        (market === "all" || r.market === market) &&
        (!text || `${r.player} ${r.game}`.toLowerCase().includes(text))
    );
  }, [data, q, type, market]);
  useEffect(() => setPage(1), [q, type, market]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const shown = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <>
      <div className="row dashboard-controls">
        <input placeholder="Player or team" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="all">All types</option>
          <option value="better">Better line (higher or similar odds)</option>
          <option value="same">Same line, higher odds</option>
          <option value="combo">Double / Triple Double, higher odds</option>
        </select>
        <select value={market} onChange={(e) => setMarket(e.target.value)}>
          <option value="all">All markets</option>
          <option>Player Points</option>
          <option>Double Double</option>
          <option>Triple Double</option>
        </select>
        <span className="muted">
          {rows.length} results{data ? ` · updated ${ago(data.generatedAt)}` : ""}
        </span>
      </div>
      {error && <p>Could not load: {error}</p>}
      {data && !data.rows.length && (
        <p className="muted">
          No results now. Results appear when both FanDuel and {BOOK_NAME} have the same game and player, and {BOOK_NAME} has a
          better line or a higher price. Games that have started are not shown.
        </p>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Game</th>
              <th>Start</th>
              <th>Player</th>
              <th>Market</th>
              <th>Side</th>
              <th>FanDuel line</th>
              <th>FanDuel odds</th>
              <th>Odds type</th>
              <th>Book</th>
              <th>{BOOK_NAME} line</th>
              <th>{BOOK_NAME} odds</th>
              <th>Line diff</th>
              <th>Odds diff</th>
              <th>Type</th>
              <th>Last update</th>
              <th>FD opening line</th>
              <th>FD current main line</th>
              <th>Movement</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={`${r.fdGameId}|${r.playerKey}|${r.market}|${r.side}|${r.fdLine}|${r.otherLine}|${i}`}>
                <td>{r.game}</td>
                <td>{when(r.startTime)}</td>
                <td>{r.player}</td>
                <td>{r.market}</td>
                <td>{side(r.side)}</td>
                <td className="num">{r.fdLine ?? "–"}</td>
                <td className="num">{odds(r.fdOdds)}</td>
                <td>{r.fdCalculated ? <span className="badge badge--calc">Calculated Odds</span> : "Original"}</td>
                <td>{BOOK_NAME}</td>
                <td className="num">{r.otherLine ?? "–"}</td>
                <td className="num">{odds(r.otherOdds)}</td>
                <td className={diffClass(r.lineDiff)}>{signed(r.lineDiff, 1)}</td>
                <td className={diffClass(r.oddsDiff)}>{signed(r.oddsDiff, 4)}</td>
                <td><span className={`badge badge--${r.type}`}>{r.typeLabel}</span></td>
                <td title={`Both prices checked ${ago(r.checkedAt)}`}>{when(r.updatedAt)}</td>
                <td>{r.market === "Player Points" ? opening(r) : "–"}</td>
                <td>{r.market === "Player Points" ? (r.currentMainline ?? "–") : "–"}</td>
                <td className="num">{r.market === "Player Points" ? signed(r.movement, 1) : "–"}</td>
                <td>
                  {r.market === "Player Points" && r.mainlineEntries > 0 && (
                    <button type="button" className="linklike" onClick={() => onHistory(r)}>
                      History
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} pages={pages} setPage={setPage} />
      <p className="muted small">
        Line diff: how much better {BOOK_NAME}'s line is (Over: lower, Under: higher). Calculated Odds are not FanDuel prices: they
        are estimated fair odds for a side FanDuel does not offer (FanDuel odds × 1.07, then fair ÷ (fair − 1), an assumed 7%
        margin). Odds are rounded to 4 decimals for display only.
      </p>
    </>
  );
}

function Mainlines({ onHistory }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("movement");
  const [page, setPage] = useState(1);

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

  const rows = useMemo(() => {
    const text = q.trim().toLowerCase();
    const list = (data?.rows ?? []).filter((r) => !text || `${r.player} ${r.game}`.toLowerCase().includes(text));
    const t = (v) => (v ? new Date(v).getTime() : Infinity);
    return list.sort((a, b) =>
      sort === "movement"
        ? Math.abs(b.movement) - Math.abs(a.movement) || b.entries - a.entries
        : sort === "recent"
          ? t(b.lastChangeAt) - t(a.lastChangeAt)
          : t(a.startTime) - t(b.startTime) || a.game.localeCompare(b.game) || a.player.localeCompare(b.player)
    );
  }, [data, q, sort]);
  useEffect(() => setPage(1), [q, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const shown = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <>
      <div className="row dashboard-controls">
        <input placeholder="Player or team" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="movement">Biggest movement first</option>
          <option value="recent">Latest change first</option>
          <option value="game">By game start</option>
        </select>
        <span className="muted">{rows.length} players · FanDuel Player Points main lines, games seen in the last 2 days</span>
      </div>
      {error && <p>Could not load: {error}</p>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Game</th>
              <th>Start</th>
              <th>Player</th>
              <th>Opening line</th>
              <th>Current main line</th>
              <th>Total movement</th>
              <th>Line changes</th>
              <th>Last change</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={`${r.fdGameId}|${r.playerKey}`}>
                <td>{r.game}</td>
                <td>{when(r.startTime)}</td>
                <td>{r.player}</td>
                <td className="num">{opening(r)}</td>
                <td className="num">{r.currentMainline}</td>
                <td className={diffClass(r.movement)}>{signed(r.movement, 1)}</td>
                <td>{r.entries - 1}</td>
                <td>{when(r.lastChangeAt)}</td>
                <td>
                  <button type="button" className="linklike" onClick={() => onHistory(r)}>
                    History
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} pages={pages} setPage={setPage} />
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
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Line</th>
                <th>Change</th>
                <th>Over odds</th>
                <th>Under odds</th>
              </tr>
            </thead>
            <tbody>
              {(rows ?? []).map((r, i) => (
                <tr key={i}>
                  <td>
                    {new Date(r.at).toLocaleString()}
                    {i === 0 && <span className="muted"> · {r.is_opening ? "opening" : "first recorded"}</span>}
                  </td>
                  <td>{r.line}</td>
                  <td>{i === 0 ? "–" : signed(r.line - rows[i - 1].line, 1)}</td>
                  <td>{odds(r.over_odds)}</td>
                  <td>{odds(r.under_odds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row">
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function Pager({ page, pages, setPage }) {
  if (pages <= 1) return null;
  return (
    <div className="row">
      <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
        Prev
      </button>
      <span>
        Page {page}/{pages}
      </span>
      <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>
        Next
      </button>
    </div>
  );
}
