// BetBurger mixes timestamp formats (the spec lists seconds, milliseconds and
// "date-time" strings for different fields), so every time goes through here.
export function toMs(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return numberToMs(value);
  if (typeof value === 'string') {
    const s = value.trim();
    if (/^-?\d+(\.\d+)?$/.test(s)) return numberToMs(Number(s));
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function numberToMs(n) {
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1e14) return Math.round(n / 1000); // microseconds
  if (n >= 1e11) return Math.round(n); // milliseconds
  return Math.round(n * 1000); // seconds
}

export function num(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

// Nearest-rank percentiles; the report states this definition.
export function stats(values) {
  const a = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return { count: 0, min: null, avg: null, p50: null, p95: null, p99: null, max: null };
  const pick = p => a[Math.min(a.length - 1, Math.max(0, Math.ceil(p * a.length) - 1))];
  const avg = a.reduce((s, x) => s + x, 0) / a.length;
  return { count: a.length, min: a[0], avg, p50: pick(0.5), p95: pick(0.95), p99: pick(0.99), max: a[a.length - 1] };
}

export function topCounts(values, limit = 15) {
  const m = new Map();
  for (const v of values) m.set(v ?? 'unknown', (m.get(v ?? 'unknown') ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([name, count]) => ({ name, count }));
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function csv(rows, columns) {
  const cell = v => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map(c => cell(c.label)).join(','), ...rows.map(r => columns.map(c => cell(c.value(r))).join(','))].join('\n') + '\n';
}

export const iso = ms => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
