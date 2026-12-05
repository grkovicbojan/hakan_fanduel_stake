/**
 * Browser-side API client. It does not import `vite.config.js` (that file only runs in Node when you start Vite).
 *
 * Two modes:
 * 1) `VITE_API_ORIGIN` set at build time → requests go to that origin (production / split API host).
 * 2) Otherwise → relative URLs (`/setting`, `/dashboard`, …). In **dev/preview**, Vite proxies to the backend
 *    (`SERVER_IP`: local uses `BACKEND_PORT`; a full `https://api.example.com` URL uses default 443, no `:port`).
 *    In **production**, nginx (or similar) should proxy those paths to your backend domain, or set `VITE_API_ORIGIN`.
 *
 * `__BACKEND_PORT__` comes from Vite `define` in `vite.config.js` and is only used by `absoluteBaseUrl()` helpers.
 */
const backendPort = Number.parseInt(__BACKEND_PORT__, 10);

/**
 * Optional absolute API origin. If empty, use same-origin paths (works with Vite proxy or nginx proxy).
 */
function baseUrl() {
  const origin =
    typeof import.meta.env.VITE_API_ORIGIN === "string" ? import.meta.env.VITE_API_ORIGIN.trim() : "";
  if (origin) return origin.replace(/\/+$/, "");
  return "";
}

function apiHost() {
  if (typeof window !== "undefined" && window.location?.hostname) {
    return window.location.hostname;
  }
  return "localhost";
}

function absoluteBase() {
  return `http://${apiHost()}:${backendPort}`;
}

async function parseJson(response) {
  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }
  return response.json();
}

function url(path) {
  const b = baseUrl();
  return b ? `${b}${path}` : path;
}

export const api = {
  // Line comparison (Tipico page)
  getLinesStatus: () => fetch(url("/lines/status")).then(parseJson),
  getLinesCompare: (book = "tipico") => fetch(`${url("/lines/compare")}?book=${encodeURIComponent(book)}`).then(parseJson),
  getLinesMainlines: () => fetch(url("/lines/mainlines")).then(parseJson),
  getLinesHistory: (gameId, playerKey) =>
    fetch(`${url("/lines/history")}?gameId=${encodeURIComponent(gameId)}&playerKey=${encodeURIComponent(playerKey)}`).then(parseJson),
  getDashboard: ({ threshold = 0 } = {}) =>
    fetch(`${url("/dashboard")}?threshold=${encodeURIComponent(Math.max(0, Number(threshold) || 0))}`).then(
      parseJson
    ),
  getDashboardWebsites: () => fetch(url("/dashboard/websites")).then(parseJson),
  getLatestScrapedByUrl: (u) =>
    fetch(`${url("/setting/scraped")}?url=${encodeURIComponent(u)}`).then(parseJson),
  getWebsiteMatchesByUrl: (u) =>
    fetch(`${url("/setting/matches")}?url=${encodeURIComponent(u)}`).then(parseJson),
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
    fetch(`${url("/alert")}?page=${page}&pageSize=${pageSize}`).then(parseJson),
  /** When not using Vite proxy, call backend directly (e.g. quick scripts). */
  absoluteBaseUrl: () => absoluteBase()
};
