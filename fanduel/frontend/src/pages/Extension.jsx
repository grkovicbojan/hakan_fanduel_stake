import { useEffect, useState } from "react";

// Files written by scripts/pack-extension.mjs at build time. Admin only (the server enforces it).
const BASE = `${import.meta.env.BASE_URL}extension-pack/`;

export default function Extension() {
  const [pack, setPack] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${BASE}files.json`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setPack)
      .catch((e) => setError(`The extensions are not packed yet (${e.message}). Run: npm run build:frontend`));
  }, []);

  return (
    <section>
      <h2>Browser extensions</h2>
      <p className="muted">
        Each sub-project has its own Chrome extension. Only the admin can see this page.
        {pack && ` Built ${new Date(pack.builtAt).toLocaleString()}.`}
      </p>
      {error && <p>{error}</p>}
      {pack?.extensions?.map((ext) => <ExtensionCard key={ext.id} ext={ext} />)}
      <h3>Install (same for every extension)</h3>
      <ol>
        <li>Download the zip and unzip it.</li>
        <li>In Chrome, open <code>chrome://extensions</code>.</li>
        <li>Turn on <b>Developer mode</b> (top right).</li>
        <li>
          Click <b>Load unpacked</b> and choose the unzipped folder. To update, remove the old one first, or load the new
          folder over it.
        </li>
        <li>Click the extension icon and press <b>Start</b>. Keep Chrome open.</li>
      </ol>
    </section>
  );
}

function ExtensionCard({ ext }) {
  const [open, setOpen] = useState("");
  return (
    <div className="website-card" style={{ marginTop: 16 }}>
      <div className="website-card-head">
        <b>{ext.title}</b>
        <span className="badge">{ext.subProject}</span>
      </div>
      <p className="muted">
        {ext.note} Folder <code>{ext.folder}</code> · sends to {ext.apiBase}
      </p>
      <p>
        <a href={`${BASE}${ext.zip}`} download>
          <b>Download {ext.zip}</b>
        </a>
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>File</th>
              <th>Size</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {ext.files.map((f) => (
              <tr key={f.name}>
                <td>
                  <code>{f.name}</code>
                </td>
                <td>{(f.size / 1024).toFixed(1)} KB</td>
                <td>
                  <button type="button" onClick={() => setOpen(open === f.name ? "" : f.name)}>
                    {open === f.name ? "Hide" : "View"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && (
        <>
          <h3>{open}</h3>
          <pre className="source">{ext.files.find((f) => f.name === open)?.text}</pre>
        </>
      )}
    </div>
  );
}
