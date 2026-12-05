/**
 * @typedef {{ matchName: string, matchUrl: string, startTime?: string | null }} ExtractedMatch
 */

import { isStakeHostUrl } from "../lib/stakeHosts.js";
import { extractFanduelSportbookMatches, extractFanduelSportbookDetails } from "./fanduel.js";
import { extractStakeSportbookMatches, extractStakeSportbookDetails } from "./stake.js";
import { isFanduelSportsbook } from "./common.js";

/**
 * Best-effort extraction of “matches” (games / events) from scraped sportsbook HTML.
 * Uses (1) JSON inside <script> tags and (2) same-host links as fallbacks.
 *
 * @param {string} html — raw HTML from scraped_infos.result
 * @param {string} websiteUrl — tab URL used for resolving relative links and host filter
 * @returns {ExtractedMatch[]}
 */
export function extractMatchFromWebsite(html, websiteUrl) {
  if (!html || typeof html !== "string" || !websiteUrl) return [];

  if (isFanduelSportsbook(websiteUrl)) {
    return extractFanduelSportbookMatches(html, websiteUrl);
  }

  return [];
}

export async function extractMatchFromAPI(websiteUrl) {
  if (!websiteUrl || typeof websiteUrl !== "string") return [];
  if (isStakeHostUrl(websiteUrl)) {
    return extractStakeSportbookMatches(websiteUrl);
  }
  return [];
}

export function extractDetailFromWebsite(html, websiteUrl) {

  let result = [];
  if (!html || typeof html !== "string") return [];
  if (isFanduelSportsbook(websiteUrl)) {
    const rows = extractFanduelSportbookDetails(html, websiteUrl);
    result = rows
      .map((item) => ({
        url: typeof item?.url === "string" ? item.url.trim() : "",
        category: typeof item?.category === "string" ? item.category.trim() : "",
        value: Number(item?.value) > 0 ? Number(item?.value) / 100 + 1 : -100 / Number(item?.value) + 1
      }))
      .filter((item) => item.url && item.category && Number.isFinite(item.value));
  }
  return result;
}

export async function extractDetailFromAPI(websiteUrl) {
  if (!websiteUrl || typeof websiteUrl !== "string") return [];
  if (isStakeHostUrl(websiteUrl)) {
    return extractStakeSportbookDetails(websiteUrl);
  }
  return [];
}
