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
    main: [main[0]?.line, main.find(r => r.side === "over")?.odds, main.find(r => r.side === "under")?.odds]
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
export function project(lines, confirmed = false, valueCandidates = null) {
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
      // Telegram can price a Tipico selection before an ALT (or even the
      // player's MAIN) is posted. Keep these candidates out of the web feed.
      if (valueCandidates && player && uniqueLine(other)) collectValues(player,other);
      if (!player || !uniqueLine(player) || !uniqueLine(other)) {
        for (const t of other) add(null, t, false);
        continue;
      }
      const main = mains(player);
      if (!comparableMains(main[0].line,other[0].line)) continue;
      used.add(fk);
      const reference = main[0].line, target = other[0].line;
      const preferred = direction(reference, target);
      const alternatives = player.filter(r => r.source === "alt" && r.line === target);
      for (const side of ["over", "under"]) {
        const f = main.find(r => r.side === side), t = other.find(r => r.side === side);
        if (!f && !t) continue;
        const alt = preferred && alternatives.find(r => r.side === side);
        const base = add(f,t,Boolean(alt && t));
        if (!preferred || !t) continue;
        if (alt) {
          add(alt,t,false,"alt",reference);
        } else if (side === preferred && f) {
          const inputs = modelInputs(player);
          const model = estimateCurve(inputs, target, side);
          if (model) {
            const candidate = add({ ...f, line: target, odds: null },t,false,"alt",reference,model,inputs);
            base.estimateKey = candidate.key;
          }
        }
      }
    }
    for (const [key, player] of fd) if (!used.has(key)) for (const f of mains(player)) add(f, null, false);
  }
  return results;

  function collectValues(player, other) {
    const main = mains(player);
    const reference = main[0]?.line ?? null;
    if (main.length && (!uniqueLine(player) || !comparableMains(reference, other[0].line))) return;
    for (const t of other) {
      const exact = r => r.line === t.line && r.side === t.side;
      // Compare like for like. Never replace a posted price with a more
      // attractive estimate, or infer the missing side from a one-sided ALT.
      const posted = main.find(exact) ?? player.find(r => r.source === "alt" && exact(r));
      let candidate;
      if (posted) {
        candidate = build(posted, t, false, posted.source, reference);
      } else {
        const samples = player.filter(r => r.source === "milestone" && r.side === "over");
        if (samples.length < 3) continue;
        const inputs = modelInputs(player);
        const model = estimateCurve(inputs, t.line, t.side);
        if (!model) continue;
        const support = model.anchored ? [...samples,...main] : samples;
        if (support.some(r=>(r.settlement ?? "full-game") !== (t.settlement ?? "full-game"))) continue;
        const observed = Math.min(...support.map(r=>+new Date(r.last_seen_at)));
        const estimate = { ...samples[0], side:t.side, line:t.line, odds:null, last_seen_at:observed };
        candidate = build(estimate, t, false, "alt", reference, model, inputs);
      }
      // These candidates have their own freshness boundary, based on all
      // contributing samples, independent of a displayed MAIN or ALT row.
      if (candidate.compatible) valueCandidates.set(candidate.bet,{...candidate,key:'value:'+candidate.bet});
    }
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
      fdGame: f?.game_id ?? null, tpGame: t?.game_id ?? null, start: base.start_time ?? null,
      side: base.side, fdUrl: bookUrl(f), tpUrl: bookUrl(t), reference: reference ?? null,
      fdLine: f?.line ?? null, fdOdds: f?.odds ?? null, tpLine: t?.line ?? null, tpOdds: t?.odds ?? null,
      lineDiff: paired ? t.line - f.line : null, oddsDiff: paired && !model ? t.odds - f.odds : null,
      model, inputs, alreadyFair: Boolean(f?.alreadyFair),
      expires: Math.min(...[f, t].filter(Boolean).map(r => +new Date(r.last_seen_at))) + 600000
    });
  }
}
