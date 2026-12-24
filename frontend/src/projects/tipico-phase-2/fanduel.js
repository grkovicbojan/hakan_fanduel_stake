// An estimate is not a FanDuel selection. In that case navigate only to the
// actual reference main, never to the estimated threshold.
export function marketTarget(row) {
  if (!row.fdGame || !row.player) return null;
  const alt = row.kind === "alt" && !row.model;
  const line = row.model ? row.reference : row.fdLine;
  if (!Number.isFinite(line)) return null;
  return {
    kind: alt ? "alt" : "main",
    title: alt ? row.player + " - Alt Points" : "Player Points",
    player: row.player,
    line,
    side: row.side ?? "both",
    price: row.model ? null : row.fdOdds ?? null,
  };
}

export function american(price) {
  if (!(price > 1) || !Number.isFinite(price)) return "";
  return price >= 2 ? "+" + Math.round((price - 1) * 100) : String(-Math.round(100 / (price - 1)));
}

export function playerUrl(row) {
  const target = marketTarget(row);
  if (!target || !row.fdUrl) return null;
  let url;
  try { url = new URL(row.fdUrl); } catch { return null; }
  if (url.origin !== "https://sportsbook.fanduel.com" || url.username || url.password) return null;
  const game = url.pathname.match(/^\/basketball\/nba\/[^/]+-(\d+)\/?$/i);
  if (!game || game[1] !== String(row.fdGame)) return null;
  url.searchParams.set("tab", "player-points");
  // The local finder reads only the fragment. Browser text search can still
  // position already-rendered rows on devices without the optional helper.
  const params = new URLSearchParams({
    omfd: "1", game: game[1], player: target.player, market: target.kind,
    line: String(target.line), side: target.side, price: american(target.price)
  });
  const text = value => encodeURIComponent(value).replace(/-/g, "%2D");
  const hint = target.kind === "alt" ? text(target.title) :
    text(target.player) + ",-" + text((target.side === "under" ? "U " : "O ") + target.line);
  // Avoid a competing text-fragment scroll when the extension is present.
  const finder = typeof document !== "undefined" && document.documentElement.dataset.fdFinder;
  const fallback = target.kind==="main" ? "&text=Player%20Points" : "";
  url.hash = params.toString() + (finder ? "" : ":~:text=" + hint + fallback);
  return url.href;
}

// Native text fragments scroll to rendered rows without requiring an extension.
export function tipicoUrl(url, player) {
  if (!url || !player) return url;
  let target;
  try { target = new URL(url); } catch { return null; }
  if (target.protocol!=="https:" || !/(^|\.)tipico\.(de|at|com)$/.test(target.hostname)) return null;
  target.hash = ":~:text=" + encodeURIComponent(player).replace(/-/g,"%2D");
  return target.href;
}
