import { englishLogLine } from "./diagnostics.mjs";

const $ = (id) => document.getElementById(id);

$("version").textContent = "v" + chrome.runtime.getManifest().version;
const time = (at) => at ? new Date(at).toLocaleString("en-US") : "not yet recorded";

function show(state) {
  $("dot").classList.toggle("on", Boolean(state.running));
  $("status").textContent = state.running ? (state.busySince ? "Running (reading pages…)" : "Running") : "Stopped";
  const r = state.lastRound;
  $("last").textContent = r
    ? `Last round ${new Date(r.endedAt).toLocaleTimeString("en-US")}: ${r.pages} of ${r.games} games, ${r.prices} prices, ${r.errors} errors, ${r.held ?? 0} held snapshots.` +
      (r.listSource ? " NBA list: " + r.listSource + (r.cached ? " (" + r.cached + (r.cached === 1 ? " saved game)" : " saved games)") : "") + "." : "")
    : "No round yet.";
  $("progress").textContent = (state.stage ? state.stage + ". " : "") +
    "Last error-free round: " + time(state.lastSuccessAt) + ". Last prices: " + time(state.lastPriceAt) + ".";
  $("log").textContent = (state.log ?? []).map(englishLogLine).join("\n");
  const remote = state.remote;
  $("remote").textContent = !remote
    ? "Admin control: connecting…"
    : remote.commandError || remote.lastError || (!remote.lastContactAt || Date.now() - remote.lastContactAt > 75000
      ? "Admin control: awaiting heartbeat"
      : "Admin control: connected (last contact " + time(remote.lastContactAt) + ")");
}

const send = (type) => chrome.runtime.sendMessage({ type }).then(show);
$("start").addEventListener("click", () => send("start"));
$("stop").addEventListener("click", () => send("stop"));
send("status");
setInterval(() => send("status"), 2000);
