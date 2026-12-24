/**
 * Fanduel sportsbook extractor, sportsbook.fanduel.com
 */
import { parseFragment } from "parse5";
import { formatLineNumber, isFanduelSportsbook, normalizeDetailToken, normalizeStartTime, siteHostname } from "./common.js";
const NAME_KEYS = new Set([
    "name",
    "title",
    "eventName",
    "matchName",
    "competitionName",
    "eventTitle",
    "displayName",
    "label"
]);
const URL_KEYS = new Set(["url", "href", "link", "deepLink", "eventUrl", "canonicalUrl", "webUrl"]);

/** Paths that are almost never a single “match” row we want to track. */
const IGNORE_PATH = /navigation|account|login|register|promo|help|static|assets|\.(js|css|map|ico|png|jpg|svg)(\?|$)/i;

/** Paths that often indicate a concrete event / game / market page. */
const MATCH_PATH_HINT =
    /\/(event|events|game|games|fixture|fixtures|contest|competition|match|sb\/|sport\/|sports\/|league\/|nba\/|ncaab\/|wnba\/)/i;

function resolveHref(siteUrl, href) {
    if (!href || href.startsWith("javascript:") || href === "#") return null;
    try {
        return new URL(href, siteUrl).href;
    } catch {
        return null;
    }
}

function sameHost(a, siteUrl) {
    try {
        const ha = new URL(a).hostname.toLowerCase();
        const hs = new URL(siteUrl).hostname.toLowerCase();
        if (ha === hs) return true;
        return false;
    } catch {
        return false;
    }
}

/**
 * FanDuel JSON-LD often uses host-only paths (no scheme), e.g.
 * "sportsbook.fanduel.com/basketball/nba/team-a-@-team-b-35521856".
 */
function normalizePotentialMatchUrl(raw, siteUrl) {
    const t = String(raw || "").trim();
    if (!t) return null;
    if (/^https?:\/\//i.test(t)) {
        try {
            return new URL(t).href;
        } catch {
            return null;
        }
    }
    if (/^sportsbook\.fanduel\.com\//i.test(t)) {
        try {
            return new URL(`https://${t}`).href;
        } catch {
            return null;
        }
    }
    if (t.startsWith("//")) {
        try {
            return new URL(`https:${t}`).href;
        } catch {
            return null;
        }
    }
    try {
        return new URL(t, siteUrl).href;
    } catch {
        return null;
    }
}

export function extractFanduelSportbookMatches(html, websiteUrl) {
    const fromJson = extractFromScriptJson(html, websiteUrl);
    const fromAnchors = extractFromAnchors(html, websiteUrl);
    // Keep duplicate links until their dates have been resolved. A JSON record
    // or a navigation link may list the same game without a kickoff.
    const filtered = applySiteSpecificFilters([...fromJson, ...fromAnchors], websiteUrl);
    return dedupeByCanonicalMatchUrl(filtered);
}

function applySiteSpecificFilters(rows, siteUrl) {
    if (isFanduelSportsbook(siteUrl)) {
        return rows.filter(
            (r) =>
                typeof r.matchName === "string" &&
                typeof r.matchUrl === "string" &&
                r.matchName.includes("@") &&
                r.matchUrl.includes("@")
        );
    }
    return rows;
}

function dedupeByCanonicalMatchUrl(rows) {
    const map = new Map();
    for (const r of rows) {
        if (!r?.matchUrl || typeof r.matchUrl !== "string") continue;
        const canon = canonicalizeMatchUrl(r.matchUrl);
        if (!canon) continue;
        const nm = normalizeFinalMatchName(r.matchName);
        const prev = map.get(canon);
        if (!prev) {
            map.set(canon, { matchUrl: canon, matchName: nm || "", startTime: normalizeStartTime(r.startTime) });
            continue;
        }
        if (!prev.startTime) {
            prev.startTime = normalizeStartTime(r.startTime);
        }
    }
    return [...map.values()];
}

function extractFromScriptJson(html, siteUrl) {
    const out = [];
    const body = String(html || "").trim();

    // Some extension payloads are raw JSON-LD arrays/objects (no <script> wrapper).
    if ((body.startsWith("{") || body.startsWith("[")) && body.length <= 4_000_000) {
        try {
            const parsed = JSON.parse(body);
            walkJsonForMatches(parsed, 0, siteUrl, out, new WeakSet());
            return out;
        } catch {
            // continue to script tag scan fallback
        }
    }

    const scriptTag = /<script[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = scriptTag.exec(html))) {
        const scriptBody = m[1].trim();
        if (!scriptBody.startsWith("{") && !scriptBody.startsWith("[")) continue;
        if (scriptBody.length > 4_000_000) continue;
        try {
            const parsed = JSON.parse(scriptBody);
            walkJsonForMatches(parsed, 0, siteUrl, out, new WeakSet());
        } catch {
            /* not JSON */
        }
    }
    return out;
}

function fixtureLink(node, siteUrl) {
    const abs = resolveHref(siteUrl, node.attrs.find(attr => attr.name === "href")?.value);
    if (!abs || !sameHost(abs, siteUrl)) return null;
    const { pathname } = new URL(abs);
    if (IGNORE_PATH.test(pathname) || pathname.length < 12) return null;
    if (!MATCH_PATH_HINT.test(pathname) && !/\/[A-Za-z0-9_-]{10,}\b/.test(pathname)) return null;

    const slug = pathname.replace(/\/+$/, "").split("/").pop();
    let matchName;
    try {
        matchName = decodeURIComponent(slug).replace(/[-_]+/g, " ").slice(0, 120);
    } catch {
        return null;
    }
    if (isFanduelSportsbook(siteUrl) && !matchName.includes("@")) return null;
    return { matchName, matchUrl: canonicalizeMatchUrl(abs) };
}

function extractFromAnchors(html, siteUrl) {
    if (!siteHostname(siteUrl) || !/<a\b/i.test(html)) return [];

    // FanDuel renders two links per fixture, with the clock sometimes many
    // kilobytes after the first link. Never search outside the enclosing card.
    const links = [];
    const stack = [{ node: parseFragment(html), card: null }];
    while (stack.length) {
        const { node, card: parent } = stack.pop();
        let card = parent;
        if (node.tagName === "li" || node.tagName === "tr" || node.tagName === "article" ||
            node.attrs?.some(attr => attr.name === "role" && attr.value === "listitem")) {
            card = { urls: new Set(), times: new Set() };
        }
        if (node.tagName === "a") {
            const match = fixtureLink(node, siteUrl);
            if (match) {
                // A standalone link can own a nested time, but not a sibling's.
                card ??= { urls: new Set(), times: new Set() };
                card.urls.add(match.matchUrl);
                links.push({ match, card });
            }
        } else if (node.tagName === "time" && card) {
            const value = node.attrs.find(attr => attr.name === "datetime")?.value;
            const date = normalizeStartTime(value);
            if (date) card.times.add(date);
        }
        // Visit children in document order without recursion on deep pages.
        for (let i = (node.childNodes?.length ?? 0) - 1; i >= 0; i--) {
            stack.push({ node: node.childNodes[i], card });
        }
    }

    return links.map(({ match, card }) => ({
        ...match,
        startTime: card.urls.size === 1 && card.times.size === 1 ? card.times.values().next().value : null
    }));
}

/**
 * Pull candidate objects from parsed JSON (embedded in HTML).
 * Looks for sibling-like fields: a display name + a URL (absolute or FanDuel host-only) on the same host.
 */
function walkJsonForMatches(node, depth, siteUrl, out, stack) {
    if (depth > 35 || node == null) return;
    if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") return;

    if (typeof node === "object") {
        if (stack.has(node)) return;
        stack.add(node);
    }

    if (Array.isArray(node)) {
        for (const item of node) walkJsonForMatches(item, depth + 1, siteUrl, out, stack);
        return;
    }

    let name;
    let url;
    let startTime = null;
    for (const [k, v] of Object.entries(node)) {
        if (typeof v === "string") {
            const t = v.trim();
            if (!t) continue;
            if (NAME_KEYS.has(k) && t.length > 1 && t.length < 220 && !/^https?:\/\//i.test(t)) {
                if (!name || t.length > name.length) name = t;
            }
            if (URL_KEYS.has(k)) {
                const abs = normalizePotentialMatchUrl(t, siteUrl);
                if (abs && sameHost(abs, siteUrl) && !IGNORE_PATH.test(new URL(abs).pathname)) {
                    url = abs;
                }
            }
            if (!startTime && /^(start(date|time)?|commence(time)?|eventdate|fixturedate|kickoff(time)?|date)$/i.test(k)) {
                startTime = normalizeStartTime(t);
            }
        } else if (
            !startTime &&
            /^(start(date|time)?|commence(time)?|eventdate|fixturedate|kickoff(time)?|date)$/i.test(k) &&
            (typeof v === "number" || typeof v === "bigint")
        ) {
            startTime = normalizeStartTime(String(v));
        }
    }

    if (name && url && !IGNORE_PATH.test(new URL(url).pathname)) {
        out.push({ matchName: name, matchUrl: url, startTime });
    }

    if (typeof node === "object") {
        for (const v of Object.values(node)) walkJsonForMatches(v, depth + 1, siteUrl, out, stack);
    }
}

function canonicalizeMatchUrl(url) {
    if (!url || typeof url !== "string") return "";
    try {
        const u = new URL(url);
        u.search = "";
        u.hash = "";
        let host = u.hostname.toLowerCase();
        if (host.startsWith("www.")) host = host.slice(4);
        let path = u.pathname.replace(/\/+$/, "") || "/";
        return `https://${host}${path}`;
    } catch {
        return url.trim();
    }
}

/** Collapse rows that differ only by locale prefix, www, utm params, hash, trailing slash. */
function normalizeFinalMatchName(matchName) {
    if (!matchName || typeof matchName !== "string") return "";
    let s = matchName.trim();
    // 1) remove leading/trailing numeric tokens around the matchup label
    s = s.replace(/^\d+\s+/, "").replace(/\s+\d+$/, "");
    // 2) remove spaces
    s = s.replace(/\s+/g, "");
    // 3) unify separator to "-"
    s = s.replace(/@/g, "-");

    const idx = s.indexOf("-");
    if (idx < 0) return s.toLowerCase();

    // 4) left/right around separator are team names; 5) sort and rebuild
    const teamA = s.slice(0, idx).toLowerCase();
    const teamB = s.slice(idx + 1).toLowerCase();
    if (!teamA || !teamB) return s.toLowerCase();
    return [teamA, teamB].sort((a, b) => a.localeCompare(b)).join("-");
}

export function extractFanduelSportbookDetails(html, websiteUrl) {
    const out = [];
    const seen = new Set();
    const processLabels = (labels) => {
        let mainCategory = "";
        for (const label of labels) {
            if (!label.includes(",")) {
                if (isUsefulMainCategoryLabel(label)) {
                    mainCategory = normalizeMainCategory(label);
                }
                continue;
            }
            const parsed = parseSelectionLabel(label, mainCategory);
            if (!parsed) continue;
            const key = `${parsed.category}|${parsed.value}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({
                url: websiteUrl,
                category: parsed.category,
                value: parsed.value
            });
        }
    };

    const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
    let liMatch;
    let liCount = 0;
    while ((liMatch = liRe.exec(html))) {
        liCount += 1;
        const block = liMatch[1];
        const labels = extractAriaLabels(block);
        if (!labels.length) continue;
        processLabels(labels);
    }

    // Some payloads contain only a fragment (divs) without wrapping <li>.
    if (liCount === 0) {
        const labels = extractAriaLabels(html);
        processLabels(labels);
    }
    return out;
}

function extractAriaLabels(blockHtml) {
    const out = [];
    const attrRe = /aria-label="([^"]+)"/gi;
    let m;
    while ((m = attrRe.exec(blockHtml))) {
        const label = decodeHtmlEntities(String(m[1] || "")).trim();
        if (!label) continue;
        out.push(label);
    }
    return out;
}

function isUsefulMainCategoryLabel(label) {
    if (!label || typeof label !== "string") return false;
    const t = label.toLowerCase();
    if (t.includes("same game parlay available")) return false;
    return /points?|reb|rebounds?|ast|assists?|quarter|to score|player|alt|\+/.test(t);
}

function normalizeMainCategory(raw) {
    const text = decodeHtmlEntities(String(raw || ""))
        .trim()
        .replace(/\s+/g, " ");
    if (!text) return "";
    const expanded = text
        .replace(/\bAst\b/gi, "Assists")
        .replace(/\bReb\b/gi, "Rebounds")
        .replace(/\bPts\b/gi, "Points")
        .replace(/\bPlayer\b/gi, "")
        .replace(/\bAssist\b/gi, "Assists")
        .replace(/\bAlt\b/gi, "")
        .replace(/\s+/g, " ")
        .trim();
    return normalizeDetailToken(expanded.replace(/[^\w\s+.-]/g, ""));
}

function parseValueToken(token) {
    const price = String(token ?? "").trim().replace(/−/g, "-").replace(/\s+Odds$/i, "");
    if (/^even$/i.test(price)) return 100;
    if (!/^[+-]?\d+$/.test(price)) return null;
    const n = Number(price);
    return Number.isSafeInteger(n) && Math.abs(n)>=100 ? n : null;
}

function parsePointsToken(token) {
    const m = String(token || "").match(/(\d+(?:[.,]\d+)?)(?:\s*\+)?\s*(?:Over|Under|Points?)?/i);
    if (!m) return "";
    const n = Number.parseFloat(String(m[1]).replace(",", "."));
    if (!Number.isFinite(n)) return "";
    return `${formatLineNumber(n)}+Points`;
}

function parseSideToken(token) {
    const m = String(token || "").match(/\b(Over|Under)\b/i);
    if (!m) return "";
    const side = m[1].toLowerCase();
    return side === "under" ? "Under" : "Over";
}

function parseSelectionLabel(label, mainCategoryContext) {
    const parts = String(label || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    if (parts.length < 2) return null;

    const value = parseValueToken(parts[parts.length - 1]);
    if (value == null) return null;

    const first = parts[0] || "";
    const second = parts[1] || "";

    // Full inline form:
    // "1st Quarter - To Score 15+ Points, Shai Gilgeous-Alexander, +680"
    if (parts.length >= 3 && first.match(/\d+(?:[.,]\d+)?\+?\s*points?/i)) {
        const mainCategory = normalizeMainCategory(first);
        const player = normalizeDetailToken(second);
        if (!mainCategory || !looksLikePlayerName(player)) return null;
        return { category: `${mainCategory}:${player}`, value };
    }

    // Main category in first token with player prefix:
    // "Shai Gilgeous-Alexander - Alt Points, 22.5 Over, -1400 Odds"
    const dashed = first.match(/^(.*?)\s-\s(.*)$/);
    if (dashed && parts.length >= 3) {
        const player = normalizeDetailToken(dashed[1]);
        const mainCategory = normalizeMainCategory(dashed[2]);
        const points = parsePointsToken(second);
        const side = parseSideToken(second);
        if (!mainCategory || !points || !side || !looksLikePlayerName(player)) return null;
        return { category: `${mainCategory}-${side}-${points}:${player}`, value };
    }

    // Contextual form:
    // main category captured earlier, then "Player Name, Over 31.5, -110 Odds"
    const player = normalizeDetailToken(first);
    const mainCategory = normalizeMainCategory(mainCategoryContext);
    const points = parsePointsToken(second);
    const side = parseSideToken(second);
    if (!mainCategory || !points || !side || !looksLikePlayerName(player)) return null;
    return { category: `${mainCategory}-${side}-${points}:${player}`, value };
}

function decodeHtmlEntities(s) {
    return String(s || "")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/g, "'");
}

function looksLikePlayerName(s) {
    if (!s || s.length < 3 || s.length > 40) return false;
    if (/^(Over|Under|Yes|No|Home|Away)$/i.test(s)) return false;
    return /^[A-Za-z.'-]+$/.test(s);
}

