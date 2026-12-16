import { englishLogLine } from "./diagnostics.mjs";

const $ = (id) => document.getElementById(id);

function show(state) {
  $("dot").classList.toggle("on", Boolean(state.running));
  $("status").textContent = state.running ? (state.busySince ? "Running (reading pages…)" : "Running") : "Stopped";
  const r = state.lastRound;
  $("last").textContent = r
    ? `Last round ${new Date(r.endedAt).toLocaleTimeString("en-US")}: ${r.pages} of ${r.games} games, ${r.prices} prices, ${r.errors} errors.`
    : "No round yet.";
  $("log").textContent = (state.log ?? []).map(englishLogLine).join("\n");
  const remote = state.remote;
  $("remote").textContent = !remote
    ? "Admin control: connecting…"
    : remote.lastError
      ? `Admin control: not connected (${remote.lastError})`
      : `Admin control: connected (last contact ${new Date(remote.lastContactAt).toLocaleTimeString("en-US")})`;
}

const send = (type) => chrome.runtime.sendMessage({ type }).then(show);
$("start").addEventListener("click", () => send("start"));
$("stop").addEventListener("click", () => send("stop"));
send("status");
setInterval(() => send("status"), 2000);
