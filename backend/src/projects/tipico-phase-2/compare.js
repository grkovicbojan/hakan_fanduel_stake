import { fixturesByBook } from "../../common/lines/fixtures.js";
import { comparableMains } from "../../common/lines/quality.js";
import { matchPlayerKeys } from "../../common/lines/normalize.js";
import { isTipicoUrl } from "../../common/lines/tipico.js";

import { direction, priceRow, estimateCurve } from "../../../../shared/marketRules.mjs";
export { fairOdds, valuePercent } from "../../../../shared/marketRules.mjs";

export function bookUrl(row) {
  if (!row?.page_url) return null;
  try {
    const url = new URL(row.page_url);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (row.book === "fanduel" ? url.hostname !== "sportsbook.fanduel.com" : !isTipicoUrl(url)) return null;
    return url.href;
  } catch { return null; }
}

function modelInputs(rows) {
  const main = rows.filter(r => r.source === "main");
  return {
    milestones: rows.filter(r => r.source === "milestone" && r.side === "over" && r.odds > 1)
      .map(r => [r.line, r.odds]).sort((a,b) => a[0]-b[0]),
    // Use the same representation before and after a JSONB round trip.
    main: [main[0]?.line ?? null, main.find(r => r.side === "over")?.odds ?? null,
      main.find(r => r.side === "under")?.odds ?? null]
  };
}

export function estimate(rows, target, side) {
  return estimateCurve(modelInputs(rows), target, side);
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

// Show indicative value separately from settlement-verified EV.
// The inputs contain only full-game NBA player points. Different directions and
// thresholds can never produce value, even with a confirmed profile.
export function project(lines, confirmed = false, valueCandidates = null, schedules = null) {
  const results = [];
  const games = fixturesByBook(lines,{reference:"fanduel",comparison:"tipico",includeExtras:true});
  for (const {reference:fdGame,comparison:tpGame,paired} of games.values()) {
    if (!paired) {
      for (const r of mains(fdGame)) add(r, null, false);
      for (const r of tpGame) add(null, r, false);
      continue;
    }
    const fd = group(fdGame, "player_key"), tp = group(tpGame, "player_key");
    const aliases = matchPlayerKeys(names(fd), names(tp));
    const used = new Set();
    for (const [key, other] of tp) {
      const fk = aliases.get(key) ?? key;
      const player = fd.get(fk);
      const main = player ? mains(player) : [];
      if (!player || !uniqueLine(other) || (main.length && !uniqueLine(player))) {
        for (const t of other) add(null, t, false);
        continue;
      }
      const reference = main[0]?.line ?? null, target = other[0].line;
      if (main.length && !comparableMains(reference,target)) continue;
      used.add(fk);
      const paused = schedules?.get(player[0].game_id)?.fd_state?.paused;
      const preferred = reference == null ? null : direction(reference,target);
      for (const side of ["over","under"]) {
        const f = main.find(r=>r.side===side), t = other.find(r=>r.side===side);
        if (!f && !t) continue;
        // Do not replace a locked selection with a synthetic price from
        // the player's remaining milestones while the market is paused.
        const locked = paused?.some(p => p.playerKey === fk && p.side === side);
        const matched = t && !locked && exactQuote(player,t,main,reference);
        const hasAlt = matched?.kind==="alt" && !matched.model;
        const base = add(f,t,Boolean(hasAlt));
        if (!matched?.compatible) continue;
        // Display metadata only: never use the reference MAIN as the price
        // of a different target, or include it in Value update decisions.
        matched.fdMain = {line:reference, odds:f?.odds??null, at:f?.changed_at??null};
        if (valueCandidates) valueCandidates.set(matched.bet,{...matched,key:"value:"+matched.bet});
        if (matched.kind==="main") continue;
        // Retain the original MAIN comparison. Its displayed valuation uses
        // the exact target only; estimates are not selectable FanDuel prices.
        if (matched.model && f && side===preferred) base.estimateKey=matched.key;
        results.push(matched);
      }
    }
    for (const [key, player] of fd) if (!used.has(key)) for (const f of mains(player)) add(f, null, false);
  }
  return results;

  function exactQuote(player,t,main,reference) {
    const exact = r => r.line === t.line && r.side === t.side;
    // A posted exact price always supersedes the computed side.
    const posted = main.find(exact) ?? player.find(r=>r.source==="alt" && exact(r));
    if (posted) return build(posted,t,false,posted.source,reference);
    const opposite = t.side==="under" && player.find(r=>r.source==="alt" && r.side==="over" && r.line===t.line);
    const samples = player.filter(r=>r.source==="milestone" && r.side==="over");
    const inputs = modelInputs(player);
    if (opposite) inputs.opposite = opposite.odds;
    const model = estimateCurve(inputs,t.line,t.side);
    if (!model) return null;
    const support = opposite ? [opposite] : [...samples,...main];
    if (support.some(r=>(r.settlement ?? "full-game") !== (t.settlement ?? "full-game"))) return null;
    const last_seen_at = Math.min(...support.map(r=>+new Date(r.last_seen_at)));
    return build({...support[0], side:t.side, line:t.line, odds:null, last_seen_at},t,false,"alt",reference,model,inputs);
  }

  function add(...args) {
    const row = build(...args);
    results.push(row);
    return row;
  }

  function build(f, t, superseded, kind = "main", reference = f?.line, model = null, inputs = null) {
    const base = f ?? t;
    const paired = Boolean(f && t);
    const compatible = paired && f.side === t.side &&
      (f.settlement ?? "full-game") === (t.settlement ?? "full-game");
    const key = [f?.game_id ?? "", t?.game_id ?? "", base.player_key, kind, base.side].join(":");
    return priceRow({
      key, kind, superseded, compatible, delayed:Boolean(base.delayed), verified: confirmed, game: base.game_name, player: base.player_name, playerKey: base.player_key,
      fdGame: f?.game_id ?? null, tpGame: t?.game_id ?? null, start: base.start_time ?? t?.start_time ?? null,
      tpSeen:t?+new Date(t.last_seen_at):null,
      side: base.side, fdUrl: bookUrl(f), tpUrl: bookUrl(t), reference: reference ?? null,
      fdLine: f?.line ?? null, fdOdds: f?.odds ?? null, tpLine: t?.line ?? null, tpOdds: t?.odds ?? null,
      lineDiff: paired ? t.line - f.line : null, oddsDiff: paired && !model ? t.odds - f.odds : null,
      model, inputs, alreadyFair: Boolean(f?.alreadyFair),
      expires: Math.min(...[f, t].filter(Boolean).map(r => +new Date(r.last_seen_at))) + 600000
    });
  }
}
