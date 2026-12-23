// The heartbeat summary is also sent by 1.5 clients. A live control channel
// doesn't mean that a game page was read or that it contained player prices.
export function tipicoHealth(client, now) {
  if (!client.online) return ["off", "No heartbeat"];
  if (!client.running) return ["wait", "Stopped"];
  const match = client.summary?.match(/^Last round (\S+Z): (\d+) of (\d+) games, (\d+) prices, (\d+) errors(?:, (\d+) without player section, (\d+) empty sections, (\d+) unparsed pages)?/);
  if (!match) return ["wait", "Waiting for first round"];
  const [, end, pages, games, prices, errors, absent, empty, unparsed] = match;
  if (now - Date.parse(end) >= 600_000) return ["off", "No completed round for 10+ min"];
  if (+errors || +pages < +games) return ["off", "Collection errors"];
  if (!+games) return ["wait", "No upcoming games"];
  if (/\b[1-9]\d* held snapshots/.test(client.summary)) return ["wait", "Incomplete snapshots held"];
  if (+unparsed) return ["wait", "Unparsed player markets"];
  if (+absent === +games) return ["wait", "No player sections found"];
  if (!+prices) return ["wait", "No player prices found"];
  if (+absent || +empty) return ["wait", "Partial player coverage"];
  return ["on", "Prices received"];
}
