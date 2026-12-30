// The intake and portal share one process. Keep only the last list counts,
// never the page itself. A list check must not advance price freshness.
let latest = null;
export function lastTipicoList() {
  return latest;
}

export function selectTipicoGames(games, states, at, unparsed, info = {}) {
  const upcoming = [];
  let live = 0, past = 0;
  for (const game of games) {
    const state = states.get(game.gameId);
    if (game.live || state?.live_at) live++;
    else if (game.startTime && new Date(game.startTime) <= at && !(state?.pre_until > at)) past++;
    else upcoming.push(game);
  }
  if (!latest || at >= latest.checkedAt) {
    latest = { checkedAt:at, listed:games.length, live, past, upcoming:upcoming.length, unparsed, ...info };
  }
  return upcoming.sort((a,b) => String(a.startTime).localeCompare(String(b.startTime)));
}
