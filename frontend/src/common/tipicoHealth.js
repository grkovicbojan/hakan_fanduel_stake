// The heartbeat summary is also sent by 1.5 clients. A live control channel
// doesn't mean that a game page was read or that it contained player prices.
export function listHealth(list, now) {
  if (!list || !(Math.abs(now - Date.parse(list.checkedAt)) < 600000)) return null;
  const details = [list.listed+" listed",list.upcoming+" pre-match"];
  if (list.live) details.push(list.live+" live or finished");
  if (list.past) details.push(list.past+" past start time");
  if (list.unparsed) details.push(list.unparsed+" unreadable");
  const problem = !list.listed || list.unparsed > 0;
  const waiting = !problem && list.upcoming === 0;
  return { problem, waiting, detail:details.join(" · "),
    label:problem ? "Check NBA list" : waiting ? "No pre-match games" : "Pre-match games listed" };
}

export function tipicoHealth(client, now, list = null) {
  if (!client.online) return ["off", "No heartbeat"];
  if (!client.running) return ["wait", "Stopped"];
  const match = client.summary?.match(/^Last round (\S+Z): (\d+) of (\d+) games, (\d+) prices, (\d+) errors(?:, (\d+) without player section, (\d+) empty sections, (\d+) unparsed pages)?/);
  if (!match) return ["wait", "Waiting for first round"];
  const [, end, pages, games, prices, errors, absent, empty, unparsed] = match;
  if (now - Date.parse(end) >= 600_000) return ["off", "No completed round for 10+ min"];
  if (+errors || +pages < +games) return ["off", "Collection errors"];
  const status = listHealth(list,now);
  if (status?.problem) return ["off", status.label];
  if (!+games) return ["wait", status?.waiting ? status.label : "No upcoming games"];
  if (+absent === +games) return ["wait", "No player sections found"];
  if (/\b[1-9]\d* held snapshots/.test(client.summary)) return ["wait", "Incomplete snapshots held"];
  if (+unparsed) return ["wait", "Unparsed player markets"];
  if (!+prices) return ["wait", "No player prices found"];
  if (+absent || +empty) return ["wait", "Partial player coverage"];
  return ["on", "Prices received"];
}
