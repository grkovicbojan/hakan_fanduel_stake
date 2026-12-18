// Browser-side API client for the FanDuel project's server.
// VITE_API_ORIGIN (set at build time, see .env) is the address prefix: "/fanduel-api" in production, where
// the BetBurger server passes the requests on behind its login. Empty = same-origin paths (Vite dev proxy).
function baseUrl() {
  const origin =
    typeof import.meta.env.VITE_API_ORIGIN === "string" ? import.meta.env.VITE_API_ORIGIN.trim() : "";
  return origin.replace(/\/+$/, "");
}

async function parseJson(response) {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.message ?? `Request failed: ${response.status}`);
  }
  return response.json();
}

function url(path) {
  const b = baseUrl();
  return b ? `${b}${path}` : path;
}

export const api = {
  // Remote control of the browser extensions (admin only)
  getExtClients: () => fetch(url("/ext/clients"), { cache: "no-store" }).then(parseJson),
  sendExtCommand: (clientId, action, mainUrl) =>
    fetch(url(`/ext/clients/${encodeURIComponent(clientId)}/command`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, url: mainUrl || undefined })
    }).then(parseJson),
  forgetExtClient: (clientId) => fetch(url(`/ext/clients/${encodeURIComponent(clientId)}`), { method: "DELETE" }).then(parseJson),
  // Line comparison (Tipico page)
  getLinesStatus: () => fetch(url("/lines/status")).then(parseJson),
  getLinesCompare: (book = "tipico", { sameLineOnly, mainLineOnly } = {}) => {
    // The UI filters by absolute difference, so it needs both price directions.
    const params = new URLSearchParams({ book, allLines: "1" });
    if (sameLineOnly) params.set("sameLineOnly", "1");
    if (mainLineOnly) params.set("mainLineOnly", "1");
    return fetch(`${url("/lines/compare")}?${params}`).then(parseJson);
  },
  getLinesMainlines: () => fetch(url("/lines/mainlines")).then(parseJson),
  getLinesHistory: (gameId, playerKey) =>
    fetch(`${url("/lines/history")}?gameId=${encodeURIComponent(gameId)}&playerKey=${encodeURIComponent(playerKey)}`).then(parseJson),
  getDashboard: ({ threshold = 0 } = {}) =>
    fetch(`${url("/dashboard")}?threshold=${encodeURIComponent(Math.max(0, Number(threshold) || 0))}`).then(
      parseJson
    ),
  getDashboardWebsites: () => fetch(url("/dashboard/websites")).then(parseJson),
  getMatchWebsitesOverview: () => fetch(url("/setting/match-websites")).then(parseJson),
  getOddsByMatchUrl: (u) =>
    fetch(`${url("/setting/odds")}?url=${encodeURIComponent(u)}`).then(parseJson),
  getSettings: () => fetch(url("/setting")).then(parseJson),
  createSetting: (payload) =>
    fetch(url("/setting"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).then(parseJson),
  updateSetting: (id, payload) =>
    fetch(url(`/setting/${id}`), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).then(parseJson),
  deleteSetting: (id) =>
    fetch(url(`/setting/${id}`), {
      method: "DELETE"
    }),
  getAlerts: ({ page = 1, pageSize = 50 } = {}) =>
    fetch(`${url("/alert")}?page=${page}&pageSize=${pageSize}`).then(parseJson)
};
