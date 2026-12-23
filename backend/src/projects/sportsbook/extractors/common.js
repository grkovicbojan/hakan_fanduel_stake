// Helpers shared by the FanDuel and Stake readers (each file had its own copy before).

export function siteHostname(siteUrl) {
  try {
    return new URL(siteUrl).hostname;
  } catch {
    return "";
  }
}

export function isFanduelSportsbook(siteUrl) {
  return siteHostname(siteUrl) === "sportsbook.fanduel.com";
}

/** 24 → "24", 24.5 → "24.5", 24.50 → "24.5" */
export function formatLineNumber(value) {
  if (Number.isInteger(value)) return String(value);
  return String(value).replace(/\.?0+$/, "");
}

export function normalizeDetailToken(s) {
  return String(s || "")
    .trim()
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, "");
}

/** Seconds, milliseconds or a date string → ISO string, or null. */
export function normalizeStartTime(raw) {
  const t = String(raw || "").trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    if (!Number.isFinite(n) || n <= 0) return null;
    const ms = n < 1e12 ? n * 1000 : n;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  const d = new Date(t);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toISOString();
}
