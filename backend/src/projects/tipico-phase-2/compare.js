import { matchPlayerKeys } from "../../common/lines/normalize.js";
import { isTipicoUrl } from "../../common/lines/tipico.js";

export const fairOdds = (price, alreadyFair = false) => price == null ? null : price * (alreadyFair ? 1 : 1.07);
export const valuePercent = (price, fair) => price && fair ? (price / fair - 1) * 100 : null;

export function bookUrl(row) {
  if (!row?.page_url) return null;
  try {
    const url = new URL(row.page_url);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (row.book === "fanduel" ? url.hostname !== "sportsbook.fanduel.com" : !isTipicoUrl(url)) return null;
    return url.href;
  } catch { return null; }
}

// Milestones quote P(points > n - 0.5). Interpolate on the log-odds scale,
// never outside observed support. Bounds are sensitivity limits, not a CI.
export function estimate(milestones, target, side) {
  if (!Number.isInteger(target + 0.5)) return null;
  const curve = milestones.filter(r => r.source === "milestone" && r.side === "over" && r.odds > 1)
    .map(r => ({ x: r.line, p: 1 / fairOdds(r.odds) })).sort((a, b) => a.x - b.x);
  if (curve.length < 3 || curve.some((r, i) => !Number.isFinite(r.x) || !(r.p > 0 && r.p < 1) ||
    (i && (r.x <= curve[i-1].x || r.p > curve[i-1].p)))) return null;
  const lo = curve.findLast(r => r.x < target);
  const hi = curve.find(r => r.x > target);
  if (!lo || !hi || hi.x - lo.x > 10 || lo.p === hi.p) return null;
  const logit = p => Math.log(p / (1 - p));
  const pos = (target - lo.x) / (hi.x - lo.x);
  const p = curve.find(r => r.x === target)?.p ??
    1 / (1 + Math.exp(-((1 - pos) * logit(lo.p) + pos * logit(hi.p))));
  const fair = prob => 1 / (side === "over" ? prob : 1 - prob);
  return { fair: fair(p), low: Math.min(fair(lo.p), fair(hi.p)), high: Math.max(fair(lo.p), fair(hi.p)),
    samples: curve.length, lowerLine: lo.x, upperLine: hi.x, method: "milestone-logit-v1" };
}

function group(items, key) {
  const map = new Map();
  for (const item of items) {
    const id = item[key];
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(item);
  }
  return map;
}

const mains = rows => rows.filter(r => r.source === "main");
const names = players => new Map([...players].map(([key, rows]) => [key, rows[0].player_name]));
const uniqueLine = rows => new Set(mains(rows).map(r => r.line)).size === 1;

// Do not compare different books until the settlement profile has been confirmed.
// The inputs contain only full-game NBA player points. Different directions and
// thresholds can never produce value, even with a confirmed profile.
export function project(lines, confirmed = false) {
  const results = [];
  const eligible = lines.filter(r => r.market === "points" && ["over", "under"].includes(r.side) &&
    Number.isFinite(r.line) && r.odds > 1 && Number.isFinite(r.odds) && !r.calculated);
  for (const fixtures of group(eligible, "teams_key").values()) {
    const fdGames = group(fixtures.filter(r => r.book === "fanduel"), "game_id");
    const tpGames = group(mains(fixtures.filter(r => r.book === "tipico")), "game_id");
    const [fdGame] = fdGames.values(), [tpGame] = tpGames.values();
    const pairing = fdGames.size === 1 && tpGames.size === 1 &&
      (!fdGame[0].start_time || !tpGame[0].start_time ||
       Math.abs(+new Date(fdGame[0].start_time) - new Date(tpGame[0].start_time)) <= 3600000);
    if (!pairing) {
      for (const game of fdGames.values()) for (const r of mains(game)) add(r, null, false);
      for (const game of tpGames.values()) for (const r of game) add(null, r, false);
      continue;
    }
    const fd = group(fdGame, "player_key"), tp = group(tpGame, "player_key");
    const aliases = matchPlayerKeys(names(fd), names(tp));
    const used = new Set();
    for (const [key, other] of tp) {
      const fk = aliases.get(key) ?? key;
      const player = fd.get(fk);
      const ambiguous = fk !== key && (tp.has(fk) || [...aliases.values()].filter(v => v === fk).length > 1);
      if (!player || ambiguous || !uniqueLine(player) || !uniqueLine(other)) {
        for (const t of other) add(null, t, false);
        continue;
      }
      used.add(fk);
      const main = mains(player);
      for (const side of ["over", "under"]) {
        const f = main.find(r => r.side === side), t = other.find(r => r.side === side);
        if (!f && !t) continue;
        const diff = other[0].line - main[0].line;
        const relevant = diff < 0 ? side === "over" : diff > 0 ? side === "under" : t?.odds > f?.odds;
        add(f, t, Boolean(f && t && relevant));
        if (!t || !diff || !relevant) continue;
        const alt = player.find(r => r.source === "alt" && r.line === t.line && r.side === side);
        if (alt) add(alt, t, true, "alt", null, main[0].line);
        else {
          const model = estimate(player, t.line, side);
          if (model) add({ ...main[0], line: t.line, odds: null, side }, t, true, "alt", model, main[0].line);
        }
      }
    }
    for (const [key, player] of fd) if (!used.has(key)) for (const f of mains(player)) add(f, null, false);
  }
  return results;

  function add(f, t, relevant, kind = "main", model = null, reference = f?.line) {
    const base = f ?? t;
    const paired = Boolean(f && t);
    const like = paired && f.line === t.line && f.side === t.side && confirmed &&
      (f.settlement ?? "full-game") === (t.settlement ?? "full-game");
    const fair = model?.fair ?? fairOdds(f?.odds);
    const key = [f?.game_id ?? "", t?.game_id ?? "", base.player_key, kind, base.side].join(":");
    results.push({
      key, kind, relevant, game: base.game_name, player: base.player_name, playerKey: base.player_key,
      fdGame: f?.game_id ?? null, tpGame: t?.game_id ?? null, start: base.start_time ?? null,
      side: base.side, fdUrl: bookUrl(f), tpUrl: bookUrl(t), reference: reference ?? null,
      fdLine: f?.line ?? null, fdOdds: f?.odds ?? null, tpLine: t?.line ?? null, tpOdds: t?.odds ?? null,
      lineDiff: paired ? t.line - f.line : null, oddsDiff: paired && !model ? t.odds - f.odds : null,
      fair, model, ev: like ? valuePercent(t.odds, fair) : null,
      expires: Math.min(...[f, t].filter(Boolean).map(r => +new Date(r.last_seen_at))) + 600000
    });
  }
}
