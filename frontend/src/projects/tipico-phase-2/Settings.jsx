import { useEffect, useState } from "react";
import { phase, phaseUrl } from "./api.js";
import { date, odds, precise } from "./tools.js";

// Keep existing push subscriptions on their original worker scope. The new
// top-level Phase 2 page waits for the registration, not its own controller.
async function registration() {
  const reg = await navigator.serviceWorker.register("/fanduel/tipico/phase-2-push.js", { scope: "/fanduel/tipico/phase-2" });
  if (reg.active) return reg;
  const worker = reg.installing ?? reg.waiting;
  if (!worker) throw Error("The push service worker could not be installed.");
  await new Promise((resolve, reject) => {
    const finish = ok => {
      clearTimeout(timeout);
      worker.removeEventListener("statechange", check);
      if (ok) resolve();
      else reject(Error("Push setup failed. Reload Phase 2 and try again."));
    };
    const check = () => {
      if (worker.state === "activated") finish(true);
      if (worker.state === "redundant") finish(false);
    };
    const timeout = setTimeout(() => finish(false), 10000);
    worker.addEventListener("statechange", check);
    check();
  });
  return reg;
}
const supported = () => "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;

export function Settings({ board, reload }) {
  const [selected, setSelected] = useState(["movement"]);
  const [confirming, setConfirming] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!supported()) return;
    (async () => {
      const sub = await (await registration()).pushManager.getSubscription();
      if (!sub) return;
      const prefs = await phase("/push/status", { endpoint: sub.endpoint });
      if (prefs.selected.length) {
        setSelected(prefs.selected);
        setEnabled(true);
      }
    })().catch(e => setNote(e.message));
  }, []);
  async function update(remove) {
    setBusy(true);
    setNote("");
    try {
      if (!remove && await Notification.requestPermission() !== "granted") throw Error("Allow notifications in your browser settings.");
      const worker = await registration();
      let sub = await worker.pushManager.getSubscription();
      if (!remove && !sub) sub = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: board.publicKey });
      if (sub) await phase("/push", { subscription: sub, selected: remove ? [] : selected });
      if (remove && sub) await sub.unsubscribe();
      setEnabled(!remove);
      setNote(remove ? "Push disabled." : "Preferences saved for this device.");
    } catch (error) { setNote(error.message); }
    finally { setBusy(false); }
  }
  return <div className="p2-settings">
    <div>
      <h3>Device notifications · {enabled ? "On" : "Off"}</h3>
      {Object.entries(board.categories).map(([k,v]) => <label className="p2-check" key={k}>
        <input type="checkbox" checked={selected.includes(k)} onChange={e =>
          setSelected(e.target.checked ? [...selected,k] : selected.filter(x => x !== k))} />{v}</label>)}
      {supported() ? <div className="p2-actions">
        <button className="p2-primary" disabled={busy || !selected.length} onClick={() => update(false)}>{enabled ? "Save categories" : "Enable push"}</button>
        {enabled && <button disabled={busy} onClick={() => update(true)}>Disable</button>}
      </div> : <p>Push requires a supported browser and a secure connection.</p>}
      {note && <p role="status">{note}</p>}
    </div>
    <div>
      <h3>Pricing & settlement</h3>
      <p>Adjusted FanDuel = posted price × 1.07. EV = (Tipico ÷ adjusted FanDuel − 1) × 100. EV is an estimate, not a guaranteed return.</p>
      <p>Only matching lines and sides qualify. Confirm that both books use equivalent full-game NBA Player Points settlement, including overtime, participation and void rules.</p>
      {board.admin ? <label className="p2-check"><input type="checkbox" disabled={confirming !== null} checked={confirming ?? board.confirmed}
        onChange={async e => {
          setConfirming(e.target.checked);
          try { await phase("/settlement", { confirmed: e.target.checked }); await reload(); }
          catch (error) { setNote(error.message); }
          finally { setConfirming(null); }
        }}/>Matching rules verified for both books (all users)</label> :
        <strong>{board.confirmed ? "Settlement confirmed" : "Waiting for administrator verification"}</strong>}
      {board.admin && <p>Telegram destinations: {board.destinations.join(", ") || "Not configured"}. Automatic delivery uses separate server-side filters.</p>}
    </div>
  </div>;
}

export function Share({ board, path, row }) {
  const [status,setStatus] = useState("");
  if (!board.destinations.length) return null;
  return <div className="p2-actions">{board.destinations.map(channel =>
    <button key={channel} onClick={async () => {
      if (!window.confirm("Send this " + (path ? "original file and quote" : "quote") + " to the " + channel + " Telegram group?")) return;
      try {
        await phase(path || "/share", { key: row?.key, changedAt: row?.changedAt, channel, confirmed: true });
        setStatus("Sent to " + channel);
      } catch (error) { setStatus(error.message); }
    }}>Share · {channel}</button>)}{status}</div>;
}

export function Capture({ row, done }) {
  const [file,setFile] = useState(null);
  const [scene,setScene] = useState("Game");
  const [confirmed,setConfirmed] = useState(false);
  const [time,setTime] = useState("");
  const [busy,setBusy] = useState(false);
  const [note,setNote] = useState("");
  async function upload() {
    setBusy(true);
    try {
      const { id } = await phase("/media", { key: row.key, changedAt: row.changedAt, mime: file.type, size: file.size,
        scene, confirmed, capturedAt: new Date(time).toISOString() });
      const size = 512 * 1024;
      for (let offset = 0; offset < file.size; offset += size) {
        const data = await new Promise((resolve,reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(",")[1]);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file.slice(offset,offset+size));
        });
        const result = await phase("/media/" + id + "/chunk", { bytes: data, offset });
        setNote(Math.floor(result.offset / file.size * 100) + "% uploaded");
      }
      done();
    } catch (error) { setNote(error.message); }
    finally { setBusy(false); }
  }
  return <div className="p2-capture">
    <h3>Link smartphone original</h3>
    <p>Use your phone’s native screenshot or screen recorder. Show the player, line and odds. For a recording, scroll to the market and show the open slip. Do not crop or edit. Check for private details before sharing.</p>
    <p>{row.side} · FanDuel {row.fdLine ?? "—"} @ {odds(row.fdOdds)} · Tipico {row.tpLine ?? "—"} @ {odds(row.tpOdds)}</p>
    <label>Scene<select value={scene} onChange={e => setScene(e.target.value)}>
      {["Game","Open bet slip","Betting process"].map(s => <option key={s}>{s}</option>)}</select></label>
    <label>Original file · up to 45 MB<input type="file" accept="image/png,image/jpeg,video/mp4,video/quicktime,video/webm"
      onChange={e => {
        const f = e.target.files[0];
        setConfirmed(false);
        setFile(f);
        if (f) setTime(new Date(f.lastModified - new Date(f.lastModified).getTimezoneOffset()*60000).toISOString().slice(0,19));
      }}/></label>
    <label>Capture time (local)<input type="datetime-local" step="1" value={time} onChange={e => setTime(e.target.value)}/></label>
    <label className="p2-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>
      I captured this unedited original on a smartphone and verified the prices and time.</label>
    <button className="p2-primary" disabled={!file || !time || !confirmed || busy} onClick={upload}>Store original</button> {note}
  </div>;
}

export function Evidence({ files, board }) {
  return files.map(f => <article className="p2-item" key={f.id}>
    <h3>{f.snapshot.player} · {f.scene}</h3>
    <p>{f.snapshot.game} · Player Points · {f.snapshot.side} · FanDuel {f.snapshot.fdLine ?? "—"} @ {odds(f.snapshot.fdOdds)} · Tipico {f.snapshot.tpLine ?? "—"} @ {odds(f.snapshot.tpOdds)}</p>
    <p>Captured {precise(f.captured_at)} · Uploaded {date(f.created_at)} · {f.mime}</p>
    <small>SHA-256 · {f.sha256}</small>
    <a href={phaseUrl("/media/"+f.id)}>Download original</a>
    <Share board={board} path={"/media/"+f.id+"/share"} />
  </article>);
}
