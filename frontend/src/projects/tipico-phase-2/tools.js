export const odds = n => n == null ? "—" : n.toFixed(4);
export const signed = (n, digits = 1) => n == null ? "—" : (n > 0 ? "+" : "") + n.toFixed(digits);
export const date = value => value ? new Date(value).toLocaleString("en-US", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
}) : "Time unknown";
export const precise = value => new Date(value).toISOString().replace("T", " ").replace("Z", " UTC");
export function elapsed(value, now) {
  const s = Math.max(0, Math.floor((now - Date.parse(value)) / 1000));
  if (s < 60) return s + "s";
  if (s < 3600) return Math.floor(s / 60) + "m " + s % 60 + "s";
  return Math.floor(s / 3600) + "h " + Math.floor(s % 3600 / 60) + "m";
}
export function orderBy(field, direction) {
  const value = row => ["start","changedAt","firstAt"].includes(field) ? Date.parse(field==="changedAt" ? row.valueAt ?? row.changedAt : row[field]) :
    field === "ev" || field === "value" || row[field] == null ? row[field] : Math.abs(row[field]);
  return (a, b) => {
    const x = value(a), y = value(b);
    const mx = !Number.isFinite(x), my = !Number.isFinite(y);
    return mx !== my ? mx ? 1 : -1 : (x-y) * direction || Date.parse(b.changedAt)-Date.parse(a.changedAt);
  };
}
