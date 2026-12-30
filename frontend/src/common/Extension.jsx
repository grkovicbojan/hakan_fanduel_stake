import "./extension.css";
import { useCallback, useEffect, useState } from "react";
import DataTable from "./DataTable.jsx";
import { api } from "./adminApi.js";
import { listHealth, tipicoHealth } from "./tipicoHealth.js";

// Files written by scripts/pack-extension.mjs at build time. Admin only (the server enforces it).
const BASE = "/fanduel/extension-pack/";

export default function Extension() {
  const [pack, setPack] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${BASE}files.json`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setPack)
      .catch((e) => setError(`The extensions are not packed yet (${e.message}). Run: npm run pack:extensions`));
  }, []);

  return (
    <section className="extension-admin">
      <RemoteControl />
      <h2 style={{ marginTop: 32 }}>Download</h2>
      <p className="muted">
        There are 2 extensions. The BetBurger tool needs none: the server reads BetBurger's API.
        {pack && ` Built ${new Date(pack.builtAt).toLocaleString("en-US")}.`}
      </p>
      {error && <p>{error}</p>}
      {pack?.extensions?.map((ext) => <ExtensionCard key={ext.id} ext={ext} />)}
      <h3>Install (same for every extension)</h3>
      <ol>
        <li>Download the zip and unzip it.</li>
        <li>In Chrome, open <code>chrome://extensions</code>.</li>
        <li>Turn on <b>Developer mode</b> (top right).</li>
        <li>
          For a new installation, click <b>Load unpacked</b> and choose the unzipped folder.
          To update, replace the files in the existing folder and click <b>Reload</b> on the extension.
          Do not install a second copy. Check the version and last round above.
        </li>
        <li>
          Press <b>Start</b> at the top of this page (or in the extension's own window). Keep Chrome open.
        </li>
      </ol>
    </section>
  );
}

function ExtensionCard({ ext }) {
  const [open, setOpen] = useState("");
  const version = JSON.parse(ext.files.find((f) => f.name === "manifest.json").text).version;
  return (
    <div className="website-card" style={{ marginTop: 16 }}>
      <div className="website-card-head">
        <b>{ext.title} · v{version}</b>
        <span className="badge">{ext.subProject}</span>
      </div>
      <p className="muted">
        {ext.note} Unzips to the folder <code>{ext.folder}</code> · sends to {ext.apiBase}
      </p>
      <p>
        <a href={`${BASE}${ext.zip}?v=${encodeURIComponent(version)}`} download>
          <b>Download {ext.zip}</b>
        </a>
      </p>
      <DataTable
        rows={ext.files}
        rowKey={(f) => f.name}
        noun="files"
        pageSize={10}
        columns={[
          { key: "name", label: "File", render: (f) => <code>{f.name}</code> },
          { key: "size", label: "Size", text: (f) => `${(f.size / 1024).toFixed(1)} KB` },
          {
            key: "view",
            label: "",
            sort: false,
            filter: false,
            render: (f) => (
              <button type="button" onClick={() => setOpen(open === f.name ? "" : f.name)}>
                {open === f.name ? "Hide" : "View"}
              </button>
            )
          }
        ]}
      />
      {open && (
        <>
          <h3>{open}</h3>
          <pre className="source">{ext.files.find((f) => f.name === open)?.text}</pre>
        </>
      )}
    </div>
  );
}

const KINDS = [
  ["sportsbook", "FanDuel Sportsbook extension"],
  ["tipico", "Tipico extension"]
];
const KIND = Object.fromEntries(KINDS);

function ago(iso, nowMs) {
  const s = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 1000));
  if (s < 90) return `${s} s ago`;
  if (s < 90 * 60) return `${Math.round(s / 60)} min ago`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

// The admin starts and stops the extensions here. Each extension asks the server for commands every 30 s.
function RemoteControl() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(
    () =>
      api
        .getExtClients()
        .then((d) => {
          setData(d);
          setError("");
        })
        .catch((e) => setError(e.message)),
    []
  );
  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);
  const nowMs = data ? new Date(data.now).getTime() : Date.now();

  return (
    <>
      <h2>Browser extensions</h2>
      <p className="muted">
        Keep Chrome open. Extensions check for commands every 30 seconds.
        A 10-minute Tipico outage triggers an admin warning. Admin devices with Phase 2 push enabled also get outage and recovery alerts.
      </p>
      {error && <p className="error-text">{error}</p>}
      {/* One box per extension, always shown; one more for every extra computer it is installed on. */}
      {data &&
        KINDS.flatMap(([kind, title]) => {
          const copies = data.clients.filter((c) => c.kind === kind);
          if (!copies.length) return [<NotInstalledCard key={kind} title={title} />];
          return copies.map((c) => (
            <ClientCard key={c.clientId} client={c} list={kind==="tipico" ? data.tipicoList : null} urls={data.sportsbookUrls} nowMs={nowMs} reload={load} />
          ));
        })}
    </>
  );
}

function NotInstalledCard({ title }) {
  return (
    <div className="website-card" style={{ marginTop: 12 }}>
      <div className="website-card-head">
        <b>{title}</b>
        <span className="badge badge--off">Not installed</span>
      </div>
      <p className="muted">
        Not connected yet. Install the new version (Download, below) in Chrome on the computer that should run it.
        A few seconds later the Start and Stop buttons work here.
      </p>
      <div className="row">
        <button type="button" disabled>
          Start
        </button>
        <button type="button" disabled>
          Stop
        </button>
      </div>
    </div>
  );
}

function ClientCard({ client: c, list, urls, nowMs, reload }) {
  const [mainUrl, setMainUrl] = useState(urls.includes(c.url) ? c.url : (urls[0] ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showLog, setShowLog] = useState(false);
  const pending = c.command && !c.commandDone;
  const sportsbook = c.kind === "sportsbook";
  const status = listHealth(list,nowMs);
  const [tone, health] = sportsbook ? [] : tipicoHealth(c, nowMs, list);
  const run = (fn) => async () => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="website-card" style={{ marginTop: 12 }}>
      <div className="website-card-head">
        <b>{KIND[c.kind] ?? c.kind}</b>
        <span className={`badge badge--${c.online ? "on" : "off"}`}>{c.online ? "Online" : "Offline"}</span>
        <span className={`badge badge--${c.running ? "on" : "wait"}`}>{c.running ? "Running" : "Stopped"}</span>
        {health && <span className={`badge badge--${tone}`}>{health}</span>}
        {pending && (
          <span className="badge badge--wait">{c.command.action === "start" ? "Start" : "Stop"} sent, waiting…</span>
        )}
      </div>
      <p className="muted">
        Computer {c.ip || "?"} · {c.browser || "?"} · version {c.version || "?"} · last contact {ago(c.lastSeenAt, nowMs)}
      </p>
      {c.url && (
        <p>
          Address: <code>{c.url}</code>
        </p>
      )}
      {health === "Using saved games" && <p className="banner warn">
        The NBA list is incomplete. Previously listed games are checked again until kickoff, for up to 24 hours.
        Only fresh player pages can update prices.
      </p>}
      {health === "NBA list unavailable" && <p className="banner warn">
        No readable game list or eligible saved games. Open the log for the latest page checks.
      </p>}
      {health === "No player sections found" && <p className="banner warn">
        Game pages loaded, but no player section was detected. It may not be published or the page layout may have changed.
        No new prices were saved. Open the event and check the player section.
      </p>}
      {health === "Incomplete snapshots held" && <p className="banner warn">
        Incomplete scans were not used to replace previous prices. Open the log for details.
      </p>}
      {status && <p className="muted">Last list check · {ago(list.checkedAt,nowMs)} · {status.detail}</p>}
      {c.summary && <p className="muted">{c.summary}</p>}
      <div className="row">
        {sportsbook && (
          <select value={mainUrl} onChange={(e) => setMainUrl(e.target.value)} disabled={busy}>
            {urls.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          disabled={busy || (sportsbook && !mainUrl)}
          onClick={run(() => api.sendExtCommand(c.clientId, "start", sportsbook ? mainUrl : undefined))}
        >
          {c.running ? "Restart" : "Start"}
        </button>
        <button type="button" disabled={busy} onClick={run(() => api.sendExtCommand(c.clientId, "stop"))}>
          Stop
        </button>
        {c.log?.length > 0 && (
          <button type="button" className="linklike" onClick={() => setShowLog(!showLog)}>
            {showLog ? "Hide log" : "Show log"}
          </button>
        )}
        {!c.online && (
          <button type="button" className="linklike" disabled={busy} onClick={run(() => api.forgetExtClient(c.clientId))}>
            Remove from list
          </button>
        )}
      </div>
      {error && <p className="error-text">{error}</p>}
      {showLog && <pre className="source">{c.log.join("\n")}</pre>}
    </div>
  );
}
