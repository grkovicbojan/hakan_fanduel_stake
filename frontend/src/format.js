export const odds = x => (x == null ? '–' : Number(x).toFixed(2));
export const pct = (x, d = 2) => (x == null ? '–' : `${Number(x).toFixed(d)}%`);
export const share = x => (x == null ? 'not measured' : `${(x * 100).toFixed(1)}%`);
export const int = x => (x == null ? '–' : Math.round(x).toLocaleString('en-US'));

export function duration(ms) {
  if (ms == null || !Number.isFinite(ms)) return '–';
  const sign = ms < 0 ? '−' : '';
  const s = Math.abs(ms) / 1000;
  if (s < 1) return `${sign}${Math.round(Math.abs(ms))} ms`;
  if (s < 60) return `${sign}${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${sign}${m} min ${Math.round(s % 60)} s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${sign}${h} h ${m % 60} min`;
  return `${sign}${Math.floor(h / 24)} d ${h % 24} h`;
}

export const seconds = s => (s == null ? '–' : duration(s * 1000));
export const utc = ms => (ms == null ? '–' : `${new Date(ms).toISOString().replace('T', ' ').slice(0, 19)} UTC`);
export const ago = (ms, now = Date.now()) => (ms == null ? '–' : `${duration(now - ms)} ago`);

export function bytes(n) {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}

// Same maths as the backend (proportional method), for the live preview.
export function fairPrice(pinnacle, others) {
  const all = [pinnacle, ...others];
  if (all.some(o => !(o > 1))) return null;
  const sum = all.reduce((s, o) => s + 1 / o, 0);
  return { fair: pinnacle * sum, marginPct: (sum - 1) * 100 };
}
