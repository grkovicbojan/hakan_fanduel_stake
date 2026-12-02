import { useEffect, useState } from "react";

// Files written by scripts/pack-extension.mjs at build time.
const BASE = `${import.meta.env.BASE_URL}extension-pack/`;

export default function Extension() {
  const [pack, setPack] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState("");

  useEffect(() => {
    fetch(`${BASE}files.json`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setPack)
      .catch((e) => setError(`The extension is not packed yet (${e.message}). Run: npm run build:frontend`));
  }, []);

  return (
    <section>
      <h2>Chrome extension</h2>
      <p>The extension opens FanDuel and Stake pages in Chrome and sends their odds to this server.</p>
      {error && <p>{error}</p>}
      {pack && (
        <>
          <p>
            <a href={`${BASE}${pack.zip}`} download>
              <b>Download extension (.zip)</b>
            </a>{" "}
            <span className="muted small">
              Built {new Date(pack.builtAt).toLocaleString()} · sends to {pack.apiBase}
            </span>
          </p>
          <h3>Install</h3>
          <ol>
            <li>Unzip the file.</li>
            <li>In Chrome, open <code>chrome://extensions</code>.</li>
            <li>Turn on <b>Developer mode</b> (top right).</li>
            <li>Click <b>Load unpacked</b> and choose the unzipped <code>extension</code> folder.</li>
            <li>Click the extension icon, enter the website address, and start it. Keep Chrome open.</li>
          </ol>
          <h3>Files</h3>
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
                {pack.files.map((f) => (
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
              <pre>{pack.files.find((f) => f.name === open)?.text}</pre>
            </>
          )}
        </>
      )}
    </section>
  );
}
