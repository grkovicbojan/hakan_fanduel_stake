import { useEffect, useRef, useState } from "react";
import { Pricing } from "./MonitorPanels.jsx";
import { useConfirmation } from "../../common/Confirmation.jsx";
import { phase, phaseUrl } from "./api.js";
import { maxMediaBytes, maxMediaMiB, telegramBytes } from "../../../../shared/media.mjs";
import { sendOriginal } from "./upload.js";
import { applicationKey, pushSetup } from "./push.js";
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
const help = {
  insecure: "Open Odds Monitor over HTTPS to enable notifications.",
  unsupported: "This browser does not provide Web Push. On iPhone or iPad, use iOS 16.4 or later and open the app from the Home Screen.",
  "apple-blocked": "Notifications are blocked. Open Settings → Notifications → Odds Monitor, turn on Allow Notifications, then return here.",
  blocked: "Allow notifications for this site in your browser settings, then return here.",
  loading: "Checking notification support…",
  failed: "Could not prepare notifications. Check your connection and try again."
};

function PushHelp({ state, retry }) {
  if (state === "ready") return null;
  if (state === "install") return <div className="p2-push-help" id="push-guide">
    <strong>Open Odds Monitor from your Home Screen</strong>
    <p>This browser tab cannot receive iPhone or iPad notifications.</p>
    <ol>
      <li>In Safari, tap Share → Add to Home Screen.</li>
      <li>Turn on Open as Web App if shown, then tap Add.</li>
      <li>Launch the new Odds Monitor icon, not a Safari tab.</li>
      <li>Open Phase 2 → Alerts &amp; rules → Enable push.</li>
    </ol>
  </div>;
  return <div className="p2-push-help" id="push-guide" role="status">
    {help[state]}
    {state !== "loading" && <button type="button" onClick={retry}>Check again</button>}
  </div>;
}

function TelegramAlerts() {
  const [prefs,setPrefs]=useState(null);
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  useEffect(()=>{phase("/telegram").then(setPrefs).catch(e=>setNote(e.message));},[]);
  const change=patch=>{setPrefs({...prefs,...patch});setNote("");};
  const save=async()=>{
    setBusy(true);
    try {
      setPrefs(await phase("/telegram",{enabled:prefs.enabled,events:prefs.events}));
      setNote("Telegram alerts saved.");
    } catch(e) {setNote(e.message);} finally {setBusy(false);}
  };
  return <section className="p2-telegram">
    <h3>My Telegram alerts</h3>
    {prefs && (prefs.configured ? <>
      <label><input type="checkbox" disabled={busy} checked={prefs.enabled} onChange={e=>change({enabled:e.target.checked})}/> Automatic delivery</label>
      <div className="bot-options">
        {Object.entries(prefs.options).map(([k,v])=><label key={k}><input type="checkbox" disabled={busy}
          checked={prefs.events.includes(k)} onChange={e=>change({events:e.target.checked ? [...prefs.events,k] : prefs.events.filter(x=>x!==k)})}/>{v}</label>)}
      </div>
      <button disabled={busy || (prefs.enabled && !prefs.events.length)} onClick={save}>Save Telegram alerts</button>
    </> : <p>{prefs.allowed===false ? 'Telegram is disabled for this account.' : 'Ask an administrator to configure your destination in Telegram.'}</p>)}
    {note && <p role="status">{note}</p>}
  </section>;
}

export function Settings({ board, reload }) {
  const [selected, setSelected] = useState(["movement"]);
  const [confirming, setConfirming] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState("loading");
  const [device, setDevice] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const setup = pushSetup();
    setState(setup === "ready" ? "loading" : setup);
    setDevice(null);
    setNote("");
    setEnabled(false);
    if (setup !== "ready") return;
    (async () => {
      // The registration is authoritative, even if the browser does not expose
      // a global PushManager constructor. Prepare it before the permission tap.
      const manager = (await registration()).pushManager;
      if (!manager?.subscribe || !manager.getSubscription) {
        if (active) setState("unsupported");
        return;
      }
      const sub = await manager.getSubscription();
      const prefs = sub && await phase("/push/status", { endpoint: sub.endpoint });
      if (!active) return;
      if (prefs?.selected.length && Notification.permission === "granted") {
        setSelected(prefs.selected);
        setEnabled(true);
      }
      setDevice({ manager, sub });
      setState("ready");
    })().catch(() => { if (active) setState("failed"); });
    return () => { active = false; };
  }, [attempt]);

  async function update(remove) {
    if (!device || state !== "ready") return;
    setBusy(true);
    setNote("");
    try {
      // Subscribe in the click handler itself so WebKit retains user activation.
      let sub = device.sub;
      if (!remove && (!sub || Notification.permission !== "granted")) {
        sub = await device.manager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationKey(board.publicKey) });
      }
      if (sub) await phase("/push", { subscription: sub, selected: remove ? [] : selected });
      if (remove && sub) await sub.unsubscribe();
      setDevice({ ...device, sub: remove ? null : sub });
      setEnabled(!remove);
      setNote(remove ? "Push disabled." : "Preferences saved for this device.");
    } catch (error) {
      const setup = pushSetup();
      if (setup !== "ready") {
        setState(setup);
        setEnabled(false);
      } else setNote(error.name === "NotAllowedError" ?
        "Push was not allowed. Tap Enable push and choose Allow, or check your notification settings." :
        "Could not save notifications. Please try again. (" + error.name + ")");
    } finally { setBusy(false); }
  }
  return <div className="p2-settings">
    <div>
      <h3>Device notifications · {board.pushAllowed===false ? "Paused by administrator" : enabled ? "On" : "Off"}</h3>
      {Object.entries(board.categories).map(([k,v]) => <label className="p2-check" key={k}>
        <input type="checkbox" disabled={busy || state === "loading"} checked={selected.includes(k)} onChange={e =>
          setSelected(e.target.checked ? [...selected,k] : selected.filter(x => x !== k))} />{v}</label>)}
      <PushHelp state={state} retry={() => setAttempt(n => n + 1)} />
      <div className="p2-actions">
        <button className="p2-primary" disabled={board.pushAllowed===false || state !== "ready" || busy || !selected.length} aria-describedby={state !== "ready" ? "push-guide" : undefined} onClick={() => update(false)}>{enabled ? "Save categories" : "Enable push"}</button>
        {enabled && <button disabled={busy} onClick={() => update(true)}>Disable</button>}
      </div>
      {note && <p role="status">{note}</p>}
    </div>
    <div>
      <Pricing rules={board.rules} reload={reload}/>
      <TelegramAlerts/>
      <h3>Settlement</h3>
      <p>Adjusted FanDuel = posted price × (1 + your margin / 100). EV = (Tipico ÷ adjusted FanDuel − 1) × 100. EV is an estimate, not a guaranteed return.</p>
      <p>Only matching lines and sides qualify. Confirm that both books use equivalent full-game NBA Player Points settlement, including overtime, participation and void rules.</p>
      {board.admin ? <label className="p2-check"><input type="checkbox" disabled={confirming !== null} checked={confirming ?? board.confirmed}
        onChange={async e => {
          setConfirming(e.target.checked);
          try { await phase("/settlement", { confirmed: e.target.checked }); await reload(); }
          catch (error) { setNote(error.message); }
          finally { setConfirming(null); }
        }}/>Matching rules verified for both books (all users)</label> :
        <strong>{board.confirmed ? "Settlement confirmed" : "Waiting for administrator verification"}</strong>}
      {board.admin && <p>Manual Telegram sharing: {board.destinations.map(key=>board.channelInfo?.[key]?.label ?? key).join(", ") || "Not configured"}. Manage individual bots and automatic alerts in <a href="/admin/telegram">Telegram</a>.</p>}
    </div>
  </div>;
}

export function Share({ board, path, row, mime }) {
  const ask = useConfirmation();
  const [sending, setSending] = useState(false);
  const [status,setStatus] = useState("");
  const label = key => board.channelInfo?.[key]?.label ?? key;
  const permitted = board.destinations.filter(key=>!path || board.channelInfo?.[key]?.[mime?.startsWith('video/') ? 'video' : 'photo'] !== false);
  if (!permitted.length) return null;
  return <div className="p2-actions">{permitted.map(channel =>
    <button key={channel} disabled={sending} onClick={async () => {
      if (!await ask({
        icon: "send", title: path ? "Share original on Telegram?" : "Share quote on Telegram?",
        action: path ? "Send original" : "Send quote",
        message: <>Send {path ? "the original file and quote" : "the quote"} for <strong>{row.player}</strong> to <strong>{label(channel)}</strong>?
          {path && " Check the file for private information before sharing."}</>
      })) return;
      setSending(true);
      try {
        await phase(path || "/share", { ...(!path && { key: row.key, changedAt: row.changedAt }), channel, confirmed: true });
        setStatus("Sent to " + label(channel));
      } catch (error) { setStatus(error.message); }
      finally { setSending(false); }
    }}>Share · {label(channel)}</button>)}{status}</div>;
}

export function Capture({ row, done }) {
  const [file,setFile] = useState(null);
  const [scene,setScene] = useState("Game");
  const [confirmed,setConfirmed] = useState(false);
  const [time,setTime] = useState("");
  const [busy,setBusy] = useState(false);
  const [note,setNote] = useState("");
  const pending = useRef(null);
  const tooLarge = file && file.size > maxMediaBytes;
  async function upload() {
    if (!file || tooLarge || busy) return;
    setBusy(true);
    setNote("Preparing upload…");
    try {
      if (!pending.current) {
        const { id } = await phase("/media", { key: row.key, changedAt: row.changedAt, mime: file.type, size: file.size,
          scene, confirmed, capturedAt: new Date(time).toISOString() });
        pending.current = { id, offset: 0 };
      }
      await sendOriginal(file, pending.current, phase, setNote);
      pending.current = null;
      done();
    } catch (error) {
      if (error.status && error.status < 500 && error.status !== 429) pending.current = null;
      setNote(pending.current ? "Upload interrupted. Keep this window open and tap Resume upload." : error.message);
    } finally { setBusy(false); }
  }
  return <div className="p2-capture">
    <h3>Link smartphone original</h3>
    <p><strong>Take a screenshot on the sportsbook page:</strong> iPhone with Face ID: quickly press Side + Volume Up together. With a Home button: press Home + Side or Top. Android: press Power + Volume Down.</p>
    <p>Return here to choose the unedited screenshot or recording. Store original uploads your file; it does not take the screenshot.</p>
    <p>{row.side} · FanDuel {row.fdGame && row.kind.toUpperCase()} {row.fdLine ?? "—"} @ {odds(row.fdOdds)} · Tipico {row.tpGame && "MAIN"} {row.tpLine ?? "—"} @ {odds(row.tpOdds)}</p>
    <label>Scene<select disabled={busy} value={scene} onChange={e => { pending.current = null; setNote(""); setScene(e.target.value); }}>
      {["Game","Open bet slip","Betting process"].map(s => <option key={s}>{s}</option>)}</select></label>
    <small>{scene === "Open bet slip" ? "Show the selected player, side, line and odds in the slip before confirmation. No stake or bet is required." :
      scene === "Game" ? "Show the player, market, line and odds on the event page." : "Use a native screen recording that shows the relevant market and scrolling."} Keep personal and payment details out of view.</small>
    <label>Original file · up to {maxMediaMiB} MB<input type="file" disabled={busy} accept="image/png,image/jpeg,video/mp4,video/quicktime,video/webm"
      onChange={e => {
        const f = e.target.files[0];
        pending.current = null;
        setNote("");
        setConfirmed(false);
        setFile(f);
        if (f) setTime(new Date(f.lastModified - new Date(f.lastModified).getTimezoneOffset()*60000).toISOString().slice(0,19));
      }}/></label>
    {tooLarge && <p role="alert" className="p2-red">This file exceeds {maxMediaMiB} MB. Choose a smaller original.</p>}
    <label>Capture time (local)<input type="datetime-local" step="1" value={time} disabled={busy}
      onChange={e => { pending.current = null; setNote(""); setTime(e.target.value); }}/></label>
    <label className="p2-check"><input type="checkbox" disabled={busy} checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>
      I captured this unedited original on a smartphone and verified the prices and time.</label>
    <button className="p2-primary" disabled={!file || tooLarge || !time || !confirmed || busy} onClick={upload}>
      {busy ? "Uploading…" : pending.current ? "Resume upload" : "Store original"}
    </button> <span role="status">{note}</span>
    {busy && <small>Keep this page open until the upload finishes.</small>}
  </div>;
}

export function Evidence({ files, board }) {
  return files.map(f => <article className="p2-item" key={f.id}>
    <h3>{f.snapshot.player} · {f.scene}</h3>
    <p>{f.snapshot.game} · Player Points · {f.snapshot.side} · FanDuel {f.snapshot.fdGame && f.snapshot.kind?.toUpperCase()} {f.snapshot.fdLine ?? "—"} @ {odds(f.snapshot.fdOdds)} · Tipico {f.snapshot.tpGame && "MAIN"} {f.snapshot.tpLine ?? "—"} @ {odds(f.snapshot.tpOdds)}</p>
    <p>Captured {precise(f.captured_at)} · Uploaded {date(f.created_at)} · {f.mime}</p>
    <small>SHA-256 · {f.sha256}</small>
    <a href={phaseUrl("/media/"+f.id)}>Download original</a>
    {f.size <= telegramBytes ? <Share board={board} row={f.snapshot} mime={f.mime} path={"/media/"+f.id+"/share"} /> :
      board.destinations.length > 0 && <small>This original exceeds the Telegram bot's 50 MB file limit.</small>}
  </article>);
}
