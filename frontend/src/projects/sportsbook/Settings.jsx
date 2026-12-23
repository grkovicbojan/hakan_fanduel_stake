import "./sportsbook.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DataTable from "../../common/DataTable.jsx";
import { api } from "./api.js";
import { formatRemainingToStart } from "../../common/format.js";

const initialForm = {
  url: "",
  type: "B",
  scrapeInterval: 10,
  refreshInterval: 300,
  comparisonWebsiteList: "",
  scrapeType: 0,
  apiKeys: ""
};

function rowToEditForm(row) {
  return {
    url: row.url,
    type: row.type,
    scrapeInterval: row.scrape_interval,
    refreshInterval: row.refresh_interval,
    comparisonWebsiteList: row.comparison_website_list ?? "",
    scrapeType: Number(row.scrape_type) === 1 ? 1 : 0,
    apiKeys: row.api_keys ?? ""
  };
}

function apiKeysConfiguredCount(text) {
  if (!text || typeof text !== "string") return 0;
  return text
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;
}

function groupMatchRows(rows) {
  const map = new Map();
  for (const row of rows) {
    const w = row.website;
    if (!map.has(w)) map.set(w, []);
    map.get(w).push(row);
  }
  return Array.from(map.entries());
}

export default function Settings() {
  const [rows, setRows] = useState([]);
  const [form, setForm] = useState(initialForm);
  const [edit, setEdit] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [matchOverviewRows, setMatchOverviewRows] = useState([]);
  const [matchOverviewLoading, setMatchOverviewLoading] = useState(false);
  const [detailMatchUrl, setDetailMatchUrl] = useState(null);
  const [oddRows, setOddRows] = useState([]);
  const [oddLoading, setOddLoading] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const pollingInFlightRef = useRef(false);

  const refreshSettings = useCallback(() => api.getSettings().then(setRows).catch(() => {}), []);

  const refreshMatchOverview = useCallback((silent = false) => {
    if (!silent) setMatchOverviewLoading(true);
    return api
      .getMatchWebsitesOverview()
      .then((r) => setMatchOverviewRows(r ?? []))
      .catch(() => setMatchOverviewRows([]))
      .finally(() => {
        if (!silent) setMatchOverviewLoading(false);
      });
  }, []);

  const reloadAll = useCallback(
    async (silent = false) => {
      await Promise.all([refreshSettings(), refreshMatchOverview(silent)]);
    },
    [refreshMatchOverview, refreshSettings]
  );

  useEffect(() => {
    let cancelled = false;
    const runPoll = async (silent) => {
      if (pollingInFlightRef.current) return;
      pollingInFlightRef.current = true;
      try {
        await reloadAll(silent);
      } finally {
        pollingInFlightRef.current = false;
      }
    };
    void runPoll(false);
    const id = window.setInterval(() => {
      if (!cancelled) void runPoll(true);
    }, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [reloadAll]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!detailMatchUrl) {
      setOddRows([]);
      return;
    }
    setOddLoading(true);
    setOddRows([]);
    api
      .getOddsByMatchUrl(detailMatchUrl)
      .then((r) => setOddRows(r ?? []))
      .catch(() => setOddRows([]))
      .finally(() => setOddLoading(false));
  }, [detailMatchUrl]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      setEdit(null);
      setEditForm(null);
      setDetailMatchUrl(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const matchGroups = useMemo(() => groupMatchRows(matchOverviewRows), [matchOverviewRows]);

  const create = async () => {
    await api.createSetting(form);
    setForm(initialForm);
    await reloadAll(true);
  };

  const remove = async (id) => {
    await api.deleteSetting(id);
    await reloadAll(true);
  };

  const openEdit = (row) => {
    setEdit(row.id);
    setEditForm(rowToEditForm(row));
  };

  const saveEdit = async () => {
    if (!edit || !editForm) return;
    await api.updateSetting(edit, editForm);
    setEdit(null);
    setEditForm(null);
    await reloadAll(true);
  };

  return (
    <section>
      <h2>Stake Odds Data API</h2>
      <p className="muted small">
        Per website below: set <strong>Scrape type</strong> to API for Stake rows that should use{" "}
        <a href="https://odds-data.stake.com/" target="_blank" rel="noreferrer">
          odds-data.stake.com
        </a>{" "}
        (<a href="https://docs-odds-data.stake.com/" target="_blank" rel="noreferrer">
          docs
        </a>
        ). Enter one or more API keys (comma or newline separated) in <strong>API keys</strong> to spread rate
        limits. If a Stake row has no key, <code>STAKE_ODDS_API_KEY</code> in .env is used. The game list is
        fetched automatically every scrape interval.
      </p>
      <h2>Website Infos</h2>
      <div className="form-grid">
        <input
          placeholder="Url"
          value={form.url}
          onChange={(e) => setForm({ ...form, url: e.target.value })}
        />
        <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
          <option value="B">B</option>
          <option value="C">C</option>
        </select>
        <input
          type="number"
          title="Scrape interval (seconds)"
          value={form.scrapeInterval}
          onChange={(e) => setForm({ ...form, scrapeInterval: Number(e.target.value) })}
        />
        <input
          type="number"
          title="Refresh interval (seconds)"
          value={form.refreshInterval}
          onChange={(e) => setForm({ ...form, refreshInterval: Number(e.target.value) })}
        />
        <input
          placeholder="Comparison list comma separated"
          value={form.comparisonWebsiteList}
          onChange={(e) => setForm({ ...form, comparisonWebsiteList: e.target.value })}
        />
        <select
          value={form.scrapeType}
          onChange={(e) => setForm({ ...form, scrapeType: Number(e.target.value) })}
          aria-label="Scrape type"
        >
          <option value={0}>Scrape (0)</option>
          <option value={1}>API (1)</option>
        </select>
        <textarea
          placeholder="API keys (comma or newline); empty if scrape"
          rows={2}
          value={form.apiKeys}
          onChange={(e) => setForm({ ...form, apiKeys: e.target.value })}
        />
        <button type="button" onClick={create}>
          Add
        </button>
      </div>
      <DataTable
        rows={rows}
        rowKey={(r) => r.id}
        noun="websites"
        empty="No websites yet. Add one above."
        columns={[
          {
            key: "status",
            label: "Status",
            text: (r) => (r.status === "ok" ? "ok" : "stale"),
            render: (r) => <span className={r.status === "ok" ? "status-dot status-dot--ok" : "status-dot status-dot--stale"} />
          },
          {
            key: "lastScrapedAgoSeconds",
            label: "Last scraped",
            value: (r) => (Number.isFinite(r.lastScrapedAgoSeconds) ? r.lastScrapedAgoSeconds : null),
            text: (r) => (Number.isFinite(r.lastScrapedAgoSeconds) ? `${r.lastScrapedAgoSeconds}s ago` : "—")
          },
          { key: "url", label: "URL" },
          { key: "type", label: "Type" },
          { key: "scrape_interval", label: "Scrape interval (s)", value: (r) => Number(r.scrape_interval) },
          { key: "refresh_interval", label: "Refresh interval (s)", value: (r) => Number(r.refresh_interval) },
          { key: "comparison_website_list", label: "Comparison list" },
          { key: "scrape_type", label: "Scrape type", text: (r) => (Number(r.scrape_type) === 1 ? "API (1)" : "Scrape (0)") },
          {
            key: "api_keys",
            label: "API keys",
            value: (r) => apiKeysConfiguredCount(r.api_keys),
            text: (r) => (apiKeysConfiguredCount(r.api_keys) > 0 ? `${apiKeysConfiguredCount(r.api_keys)} key(s)` : "—")
          },
          {
            key: "actions",
            label: "Action",
            sort: false,
            filter: false,
            render: (r) => (
              <>
                <button type="button" onClick={() => openEdit(r)}>
                  Edit
                </button>{" "}
                <button type="button" onClick={() => remove(r.id)}>
                  Delete
                </button>
              </>
            )
          }
        ]}
      />

      <h2>Match Info Based on Website</h2>
      <p className="muted small">
        All sub-URLs from match_website_infos, grouped by main website. Status uses last odds update (extension scrape
        or Stake API) vs <code>scrapeInterval</code> for that main site.
      </p>
      {matchOverviewLoading ? (
        <p>Loading…</p>
      ) : matchOverviewRows.length === 0 ? (
        <p>No rows in match_website_infos yet.</p>
      ) : (
        matchGroups.map(([website, items], groupIdx) => (
          <div
            key={website}
            className={`match-website-group ${groupIdx % 2 === 1 ? "match-website-group--alt" : ""}`}
          >
            <div className="match-website-group__title">{website}</div>
            <DataTable
              rows={items}
              rowKey={(item) => `${item.website}|${item.url}`}
              noun="matches"
              initialSort={{ key: "start_time", dir: 1 }}
              columns={[
                { key: "name", label: "Name" },
                {
                  key: "url",
                  label: "Detailed match URL",
                  render: (item) => (
                    <button type="button" className="linklike" onClick={() => setDetailMatchUrl(item.url)}>
                      {item.url}
                    </button>
                  )
                },
                { key: "extracted_odd_count", label: "Extracted odds", value: (item) => Number(item.extracted_odd_count ?? 0) },
                {
                  key: "start_time",
                  label: "Remaining time to start",
                  value: (item) => (item.start_time ? new Date(item.start_time).getTime() : null),
                  text: (item) => formatRemainingToStart(item.start_time, nowMs)
                },
                {
                  key: "lastScrapedAgoSeconds",
                  label: "Last scraped",
                  value: (item) => (Number.isFinite(item.lastScrapedAgoSeconds) ? item.lastScrapedAgoSeconds : null),
                  text: (item) => (Number.isFinite(item.lastScrapedAgoSeconds) ? `${item.lastScrapedAgoSeconds}s ago` : "—")
                },
                {
                  key: "status",
                  label: "Status",
                  text: (item) => (item.status === "ok" ? "ok" : "stale"),
                  render: (item) => (
                    <span className={item.status === "ok" ? "status-dot status-dot--ok" : "status-dot status-dot--stale"} />
                  )
                }
              ]}
            />
          </div>
        ))
      )}

      {edit != null && editForm != null ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setEdit(null)}>
          <div className="modal-panel" role="dialog" onClick={(e) => e.stopPropagation()}>
            <h3>Edit website</h3>
            <div className="modal-form">
              <label>
                Url
                <input
                  value={editForm.url}
                  onChange={(e) => setEditForm({ ...editForm, url: e.target.value })}
                />
              </label>
              <label>
                Type
                <select
                  value={editForm.type}
                  onChange={(e) => setEditForm({ ...editForm, type: e.target.value })}
                >
                  <option value="B">B</option>
                  <option value="C">C</option>
                </select>
              </label>
              <label>
                Scrape interval (s)
                <input
                  type="number"
                  value={editForm.scrapeInterval}
                  onChange={(e) =>
                    setEditForm({ ...editForm, scrapeInterval: Number(e.target.value) })
                  }
                />
              </label>
              <label>
                Refresh interval (s)
                <input
                  type="number"
                  value={editForm.refreshInterval}
                  onChange={(e) =>
                    setEditForm({ ...editForm, refreshInterval: Number(e.target.value) })
                  }
                />
              </label>
              <label>
                Comparison sites (comma separated)
                <input
                  value={editForm.comparisonWebsiteList}
                  onChange={(e) =>
                    setEditForm({ ...editForm, comparisonWebsiteList: e.target.value })
                  }
                />
              </label>
              <label>
                Scrape type (0 = scrape, 1 = API)
                <select
                  value={editForm.scrapeType}
                  onChange={(e) =>
                    setEditForm({ ...editForm, scrapeType: Number(e.target.value) })
                  }
                >
                  <option value={0}>Scrape (0)</option>
                  <option value={1}>API (1)</option>
                </select>
              </label>
              <label>
                API keys (comma or newline; multiple for rate limits)
                <textarea
                  rows={4}
                  value={editForm.apiKeys}
                  onChange={(e) => setEditForm({ ...editForm, apiKeys: e.target.value })}
                />
              </label>
            </div>
            <div className="row">
              <button type="button" onClick={saveEdit}>
                Save
              </button>
              <button type="button" onClick={() => setEdit(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {detailMatchUrl != null ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setDetailMatchUrl(null)}>
          <div className="modal-panel modal-wide" role="dialog" onClick={(e) => e.stopPropagation()}>
            <h3>Odd Infos</h3>
            <p className="muted">{detailMatchUrl}</p>
            {oddLoading ? (
              <p>Loading…</p>
            ) : oddRows.length > 0 ? (
              <DataTable
                rows={oddRows}
                noun="odds"
                pageSize={10}
                columns={[
                  { key: "category", label: "Category" },
                  { key: "value", label: "Value" },
                  {
                    key: "timestamp",
                    label: "Timestamp",
                    value: (item) => (item.timestamp ? new Date(item.timestamp).getTime() : null),
                    text: (item) => (item.timestamp ? new Date(item.timestamp).toLocaleString("en-US") : "-")
                  }
                ]}
              />
            ) : (
              <p>No rows in odd_infos for this match URL yet.</p>
            )}
            <div className="row">
              <button type="button" onClick={() => setDetailMatchUrl(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
