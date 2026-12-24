import "./sportsbook.css";
import { useEffect, useMemo, useState } from "react";
import DataTable from "../../common/DataTable.jsx";
import { api } from "./api.js";
import { formatRemainingToStart } from "../../common/format.js";

function keyOf(row) {
  return `${row.name}|${row.baseline_match_url}|${row.comparison_match_url}|${row.category}`;
}

/** 5–10 visible characters: strip https/http/www, prefer first hostname label, else host + path. */
function shortSiteLabel(url) {
  const min = 5;
  const max = 10;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./i, "");
    const path0 = (u.pathname.split("/").filter(Boolean)[0] || "").replace(/[^a-z0-9_-]/gi, "");
    const firstLabel = host.split(".")[0] || host;
    let label = firstLabel.slice(0, max);
    if (label.length >= min) return label;
    if (host.length >= min) return host.slice(0, max);
    const glued = (host.replace(/\./g, "") + path0).slice(0, max);
    if (glued.length >= min) return glued;
    return (host + path0).slice(0, max) || host.slice(0, max);
  } catch {
    const stripped = url
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .split(/[/?#]/)[0];
    const t = stripped.split(".")[0] || stripped;
    return t.length >= min ? t.slice(0, max) : stripped.slice(0, max);
  }
}

function WebsiteDetail({ w, onClose }) {
  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal-panel modal-wide" role="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="website-card website-card-modal">
          <div className="website-card-head">
            <span className="website-status" data-ok={w.status === "ok"}>
              {w.status === "ok" ? "Healthy (within refresh window)" : "Stale / not scraped"}
            </span>
            <span className="website-type">Type {w.type}</span>
          </div>
          <div className="website-url">{w.url}</div>
          <div className="website-meta">
            Last scrape: {w.lastScrapedAt ? new Date(w.lastScrapedAt).toLocaleString("en-US") : "—"} ·
            Scrape interval: {w.scrape_interval}s · Refresh window: {w.refresh_interval}s · Matches
            in DB: {w.match_total} ({w.match_pending} pending compare)
          </div>
          <div className="website-relations">
            <strong>Relationships</strong>
            <p className="muted small">
              Linked in <code>match_infos</code> where <code>baseline_url</code> or{" "}
              <code>comparison_url</code> equals this site. Comparison targets from{" "}
              <code>comparison_website_list</code>:
            </p>
            {w.comparison_urls.length === 0 ? (
              <p className="muted small">None listed.</p>
            ) : (
              <ul className="rel-list">
                {w.comparison_urls.map((u) => (
                  <li key={u}>{u}</li>
                ))}
              </ul>
            )}
          </div>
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

export default function Dashboard() {
  const [currentOddsData, setCurrentOddsData] = useState([]);
  const [oldOddsData, setOldOddsData] = useState([]);
  const [error,setError] = useState("");
  const [websiteOverview, setWebsiteOverview] = useState(null);
  const [detailWebsite, setDetailWebsite] = useState(null);
  const [disableOdds10mDeadline, setDisableOdds10mDeadline] = useState(false);
  const [thresholdInput, setThresholdInput] = useState("0");
  const [threshold, setThreshold] = useState(0);
  const [newlyAddedMinutesInput, setNewlyAddedMinutesInput] = useState("10");
  const [newlyAddedMinutes, setNewlyAddedMinutes] = useState(10);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const applyThresholdFromInput = () => {
    const n = Number.parseFloat(thresholdInput);
    const next = Number.isFinite(n) ? Math.max(0, n) : 0;
    setThresholdInput(String(next));
    setThreshold(next);
  };
  const applyNewlyAddedMinutesFromInput = () => {
    const n = Number.parseFloat(newlyAddedMinutesInput);
    const next = Number.isFinite(n) ? Math.max(0, n) : 0;
    setNewlyAddedMinutesInput(String(next));
    setNewlyAddedMinutes(next);
  };

  useEffect(() => {
    let active=true, pending=false, previous=[];
    setCurrentOddsData([]);
    setOldOddsData([]);
    const refresh=async()=>{
      if (!active || pending) return;
      pending=true;
      try {
        const [prices,sites]=await Promise.allSettled([api.getDashboard({threshold}),api.getDashboardWebsites()]);
        if (!active) return;
        if (sites.status==="fulfilled") {
          setWebsiteOverview(sites.value);
          setDetailWebsite(old=>old && sites.value.websites.find(s=>s.id===old.id));
        } else setWebsiteOverview(null);
        if (prices.status==="rejected") {
          previous=[];
          setCurrentOddsData([]);
          setError("Odds unavailable. Retrying automatically.");
          return;
        }
        setError(sites.status==="rejected" ? "Website status unavailable." : "");
        setOldOddsData(previous);
        previous=prices.value.rows ?? [];
        setCurrentOddsData(previous);
        setDisableOdds10mDeadline(Boolean(prices.value.disableOdds10mDeadline));
      } finally { pending=false; }
    };
    refresh();
    const pollId=window.setInterval(refresh,5000);
    return ()=>{active=false; window.clearInterval(pollId);};
  }, [threshold]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      setDetailWebsite(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const oldMap = useMemo(() => {
    const map = new Map();
    for (const row of oldOddsData) {
      map.set(keyOf(row), row.arbitrage);
    }
    return map;
  }, [oldOddsData]);

  const isNewlyAddedRow = (row) => {
    const createdMs = new Date(row.timestamp).getTime();
    if (!Number.isFinite(createdMs)) return false;
    return nowMs - createdMs <= newlyAddedMinutes * 60 * 1000;
  };
  // Compared with the previous refresh (5 s ago): up, down, or unchanged.
  const trendOf = (row) => {
    const previous = oldMap.get(keyOf(row));
    if (previous == null) return "same";
    if (Number(row.arbitrage) > Number(previous)) return "up";
    return Number(row.arbitrage) < Number(previous) ? "down" : "same";
  };
  const ms = (v) => {
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : null;
  };
  const time = (v) => (ms(v) == null ? "–" : new Date(v).toLocaleString("en-US"));

  const columns = [
    {
      key: "trend",
      label: "Trend",
      value: (r) => ({ up: 1, same: 0, down: -1 })[trendOf(r)],
      text: (r) => trendOf(r),
      render: (r) => {
        const t = trendOf(r);
        return t === "up" ? <span className="trend-up">▲</span> : t === "down" ? <span className="trend-down">▼</span> : "–";
      }
    },
    { key: "name", label: "Name" },
    {
      key: "baseline_match_url",
      label: "Baseline match",
      sort: false,
      render: (r) => (
        <a href={r.baseline_match_url} target="_blank" rel="noopener noreferrer">
          Open
        </a>
      )
    },
    {
      key: "comparison_match_url",
      label: "Comparison match",
      sort: false,
      render: (r) => (
        <a href={r.comparison_match_url} target="_blank" rel="noopener noreferrer">
          Open
        </a>
      )
    },
    { key: "category", label: "Category" },
    { key: "arbitrage", label: "Arbitrage (%)", value: (r) => Number(r.arbitrage), text: (r) => Number(r.arbitrage).toFixed(4) },
    {
      key: "start_time",
      label: "Remaining to start",
      value: (r) => ms(r.start_time),
      text: (r) => formatRemainingToStart(r.start_time, nowMs)
    },
    { key: "baseline_value", label: "Baseline value", value: (r) => Number(r.baseline_value), text: (r) => Number(r.baseline_value).toFixed(2) },
    {
      key: "comparison_value",
      label: "Comparison value",
      value: (r) => Number(r.comparison_value),
      text: (r) => Number(r.comparison_value).toFixed(2)
    },
    { key: "baseline_timestamp", label: "Baseline time", value: (r) => ms(r.baseline_timestamp), text: (r) => time(r.baseline_timestamp) },
    { key: "comparison_timestamp", label: "Comparison time", value: (r) => ms(r.comparison_timestamp), text: (r) => time(r.comparison_timestamp) },
    { key: "timestamp", label: "Created at", value: (r) => ms(r.timestamp), text: (r) => time(r.timestamp) }
  ];

  return (
    <section>
      <h2>Configured websites</h2>
      {error && <p className="banner warn" role="alert">{error}</p>}
      {websiteOverview == null ? (
        <p className="muted">Loading website overview…</p>
      ) : websiteOverview.total === 0 ? (
        <p className="muted">No rows in website_infos yet. Add sites under Settings.</p>
      ) : (
        <div className="website-toolbar">
          <p className="overview-total">
            <strong>{websiteOverview.total}</strong> site
            {websiteOverview.total === 1 ? "" : "s"} — click a pill for details.
          </p>
          <div className="website-pill-row">
            {websiteOverview.websites.map((w) => (
              <button
                key={w.id}
                type="button"
                className="website-pill"
                data-ok={w.status === "ok"}
                title={w.url}
                aria-label={`${w.status === "ok" ? "Scrape healthy" : "Scrape stale"}, type ${w.type}, ${w.url}`}
                onClick={() => setDetailWebsite(w)}
              >
                <span className="status-dot" aria-hidden />
                <span className="pill-type">Type {w.type}</span>
                <span className="pill-label">{shortSiteLabel(w.url)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {detailWebsite != null ? <WebsiteDetail w={detailWebsite} onClose={() => setDetailWebsite(null)} /> : null}

      <h2>Odds {disableOdds10mDeadline ? "(all compared rows)" : "(last 10 minutes)"}</h2>
      <DataTable
        rows={currentOddsData}
        rowKey={keyOf}
        columns={columns}
        noun="odds"
        pageSize={50}
        initialSort={{ key: "arbitrage", dir: -1 }}
        empty="No compared odds right now."
        rowClass={(r) => (isNewlyAddedRow(r) ? "row-new" : "")}
        toolbar={
          <>
            <label title="Show rows where comparison odd > baseline odd × (1 + threshold/100)">
              Threshold (%)
              <input
                type="number"
                min={0}
                step="0.01"
                style={{ width: 90 }}
                value={thresholdInput}
                onChange={(event) => setThresholdInput(event.target.value)}
                onBlur={applyThresholdFromInput}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  applyThresholdFromInput();
                }}
              />
            </label>
            <label title="Highlight rows created in the last N minutes">
              Highlight new (min)
              <input
                type="number"
                min={0}
                step="1"
                style={{ width: 80 }}
                value={newlyAddedMinutesInput}
                onChange={(event) => setNewlyAddedMinutesInput(event.target.value)}
                onBlur={applyNewlyAddedMinutesFromInput}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  applyNewlyAddedMinutesFromInput();
                }}
              />
            </label>
          </>
        }
      />
    </section>
  );
}
