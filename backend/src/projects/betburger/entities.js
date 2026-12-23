// Names for BetBurger's numeric IDs, from the public page
// https://www.betburger.com/api/entity_ids (see src/projects/betburger/update-entities.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'betburger-entities.json');
let cache = null;

export function entities() {
  if (!cache) {
    try {
      cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      cache = { bookmakers: {}, sports: {}, variations: {} };
    }
  }
  return cache;
}

export const PINNACLE_ID = 1;

export function bookmakerName(id) {
  return id == null ? null : entities().bookmakers[id] ?? `Bookmaker ${id}`;
}

export function sportName(id) {
  return id == null ? null : entities().sports[id]?.name ?? `Sport ${id}`;
}

function formatParam(p) {
  if (p == null) return '';
  const n = Number(p);
  return Number.isInteger(n) ? n.toFixed(1) : String(Math.round(n * 1000) / 1000);
}

export function marketLabel(type, param, sportId, period) {
  if (type == null) return null;
  const v = entities().variations[type];
  let label = v
    ? v.replaceAll('%s', formatParam(param))
    : `Market ${type}${param != null ? ` (${formatParam(param)})` : ''}`;
  const periodName = period != null && period !== 0 ? entities().sports[sportId]?.periods?.[period] : null;
  if (periodName) label += ` · ${periodName}`;
  return label;
}
