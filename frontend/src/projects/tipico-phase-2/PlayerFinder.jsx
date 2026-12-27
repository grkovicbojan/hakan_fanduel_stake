import { useEffect, useState } from "react";
import { phase } from "./api.js";
import { american, marketTarget, playerUrl } from "./fanduel.js";
import { date, odds } from "./tools.js";
import finder from "../../../../extensions/fanduel/player-finder.js?raw";

const priceText = value => value == null ? "—" : odds(value) + " (" + american(value) + ")";

function Copy({ text, label }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied");
    } catch { setStatus("Select and copy below"); }
  }
  return <>
    <button type="button" onClick={copy}>{status || label}</button>
    {status === "Select and copy below" && <textarea readOnly aria-label={label} value={text} onFocus={e => e.target.select()} />}
  </>;
}

function FinderSetup() {
  return <details className="fd-setup">
    <summary>Automatic player search · Setup</summary>
    <p>Use the link above to open the Player Points tab. Expanding Show more on another website requires a helper on this device.</p>
    <strong>iPhone · Safari shortcut</strong>
    <ol>
      <li>Copy the finder code below. In Shortcuts, create a shortcut named Find FanDuel player.</li>
      <li>In shortcut details, enable Show in Share Sheet. Choose Safari Web Pages as the input.</li>
      <li>Add Run JavaScript on Web Page. Use Shortcut Input and replace the sample code with the copied code. Save.</li>
      <li>Open the FanDuel link from this result in Safari, then tap Share → Find FanDuel player.</li>
    </ol>
    <Copy text={finder} label="Copy Safari shortcut code" />
    <details><summary>Review finder code</summary><pre>{finder}</pre></details>
    <p><strong>Desktop Chrome:</strong> FanDuel extension 1.5.0 or later runs the finder automatically. Reload this page after updating the extension.</p>
    <p>The finder only opens market controls and scrolls. It never selects odds or places a bet. Wait for its temporary notice to disappear before capturing an original.</p>
  </details>;
}

function RosterLink({row,admin,profile}) {
  const [url,setUrl]=useState(profile);
  const [draft,setDraft]=useState(profile ?? "");
  const [note,setNote]=useState("");
  useEffect(()=>{setUrl(profile);setDraft(profile ?? "");},[profile]);
  async function save() {
    try {
      const result=await phase("/profile",{key:row.playerKey,url:draft.trim()});
      setUrl(result.profile);setNote(result.profile ? "Link saved." : "Link removed.");
    } catch(e) {setNote(e.message);}
  }
  return <>
    {url && <p><a href={url} target="_blank" rel="noopener noreferrer">Open {row.player} · Player Props ↗</a>
      <small>Player page for the next game, not a guaranteed match to this historical line.</small></p>}
    {admin && <details><summary>Manage official player link</summary>
      <p>Use the FanDuel NBA Player Props URL for this player. Leave it blank to remove the link for all users.</p>
      <div className="row"><input aria-label="Official player page" type="url" value={draft} onChange={e=>setDraft(e.target.value)}/>
        <button type="button" onClick={save}>Save link</button></div>
      {note && <small role="status">{note}</small>}
    </details>}
  </>;
}

export function PlayerFinder({ row, prices, admin, profile }) {
  const [version, setVersion] = useState(() => document.documentElement.dataset.fdFinder);
  useEffect(() => {
    const check = () => setVersion(document.documentElement.dataset.fdFinder);
    window.addEventListener("fd-finder-ready", check);
    check();
    return () => window.removeEventListener("fd-finder-ready", check);
  }, []);
  const target = marketTarget(row);
  if (!target) return null;
  const href = playerUrl(row);
  const current = prices?.find(p => p.source === target.kind && p.line === target.line);
  const hasSide = target.side === "both" || current?.[target.side] != null;
  const changed = target.price != null && current?.[target.side] != null && Math.abs(current[target.side] - target.price) > 1e-8;
  const main = prices?.find(p => p.source === "main");
  const side = target.side === "both" ? "" : target.side === "over" ? "Over" : "Under";
  return <section className="fd-finder" aria-label="FanDuel player finder">
    {row.model && <p className="fd-warning">{row.model.derived?"Derived":"Estimated"} ALT {row.fdLine} is not a posted FanDuel price. The link targets the reference MAIN.</p>}
    <div className="fd-heading">
      <span className={"fd-type " + target.kind}>{target.kind.toUpperCase()}</span>
      <strong>FanDuel · {target.title}</strong>
    </div>
    <div className="fd-target">
      <strong>{row.player} · {side} {target.line}</strong>
      {target.price != null && <span>{priceText(target.price)}</span>}
    </div>
    {target.kind === "alt" && <small>Reference MAIN: {row.reference}. Look under the player's Alt Points heading, not a points milestone.</small>}
    {target.kind === "main" && <small>Look for the Player Points section with Over and Under, not 5+ or 10+ Points.</small>}
    {row.tpGame && <small>Tipico MAIN · {side} {row.tpLine} @ {odds(row.tpOdds)}</small>}
    {prices && (!current || !hasSide || changed) &&
      <p className="fd-warning">{changed ? "The FanDuel price has changed." : "This selection is not in the latest pre-match prices."} Verify the live page before saving a file.</p>}
    <div className="p2-actions">
      {href && <a className="fd-open" href={href} target="_blank" rel="noopener noreferrer">
        Open FanDuel · {target.kind.toUpperCase()} {target.line} ↗
      </a>}
      <Copy text={row.player} label="Copy player name" />
      {row.fdUrl && <a href={row.fdUrl} target="_blank" rel="noopener noreferrer">Game page ↗</a>}
    </div>
    {href && <p className="small">{version ? "Chrome finder " + version + " detected in this browser." :
      "Open the link first. If the market is collapsed, expand it or use the optional helper below."}</p>}
    <RosterLink row={row} admin={admin} profile={profile}/>
    {href && <FinderSetup />}
    {prices?.length > 0 && <details className="fd-book">
      <summary>All FanDuel lines for {row.player} · {prices.length}</summary>
      <small>Last collected {date(prices[0].checkedAt)}. Decimal (American). A dash means no posted price.</small>
      <div className="fd-ladder">
        <div><b>Market</b><b>Line</b><b>Over</b><b>Under</b></div>
        {prices.map(p => <div key={p.source + p.line} className={p === current ? "fd-current" : ""}>
          <span className={"fd-type " + p.source}>{p.source.toUpperCase()}</span>
          <strong>{p.line}</strong>
          {["over", "under"].map(dir => {
            const link = p[dir] && playerUrl({ ...row, kind: p.source, model: null, side: dir,
              fdLine: p.line, fdOdds: p[dir], reference: main?.line });
            return link ? <a key={dir} href={link} target="_blank" rel="noopener noreferrer"
              aria-label={p.source + " " + dir + " " + p.line + " at " + odds(p[dir])}>
              {odds(p[dir])}<small>{american(p[dir])} ↗</small>
            </a> : <span key={dir}>{priceText(p[dir])}</span>;
          })}
        </div>)}
      </div>
    </details>}
  </section>;
}
