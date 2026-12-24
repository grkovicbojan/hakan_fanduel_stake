import { upcomingFixtures } from "../fixtures.js";
import { parentPort } from "node:worker_threads";
import { getScrapedByUrl, upsertScrapedInfo } from "../../../common/db/scrapedRepo.js";
import {
  extractDetailFromAPI,
  extractDetailFromWebsite,
  extractMatchFromAPI,
  extractMatchFromWebsite
} from "../extractors/index.js";
import { TaskTypes } from "../orchestrator/taskQueue.js";
import {
  deleteStaleMatches,
  getMatchById,
  markMatchCompared,
  upsertMatchRecord
} from "../db/matchRepo.js";
import { findWebsiteByUrl, findWebsiteByUrlAny, listWebsites, ScrapeTypes } from "../../../common/db/websiteRepo.js";
import { getOddsByUrl, upsertOddInfos } from "../db/oddRepo.js";
import { upsertComparedInfo } from "../db/comparisonRepo.js";
import { insertAlert } from "../../../common/db/alertsRepo.js";
import { replaceMatchWebsiteInfos, findMainWebsiteByUrl } from "../db/matchWebsiteRepo.js";
import { logger } from "../../../common/lib/logger.js";

async function handleExtractMainScrape(task) {
  const websiteUrl = task.note;

  const scraped = await getScrapedByUrl(websiteUrl);
  if (!scraped) {
    logger.warn("EXTRACT_MAIN skipped: no scraped_infos HTML for this URL (extension must POST /api/scrape first).", {
      websiteUrl
    });
    return [];
  }
  return extractMatchFromWebsite(scraped.result, websiteUrl);
}

async function handleExtractMainApi(task) {
  const websiteUrl = task.note;
  if (!websiteUrl) {
    logger.warn("EXTRACT_MAIN_API skipped: no website URL provided.", { task });
    return [];
  }
  const matchInfos = await extractMatchFromAPI(websiteUrl);
  if (!Array.isArray(matchInfos)) return [];
  const list = matchInfos;
  await upsertScrapedInfo({
    url: websiteUrl,
    data: JSON.stringify(list),
    timestamp: new Date().toISOString()
  });
  return list;
}

async function handleExtractMain(task) {
  const websiteUrl = task.note;
  let extractedMatches = [];

  const websiteScrape = await findWebsiteByUrl(websiteUrl, ScrapeTypes.SCRAPE);
  const websiteApi = await findWebsiteByUrl(websiteUrl, ScrapeTypes.API);

  if (websiteScrape) {
    extractedMatches = task.fixtures ?? await handleExtractMainScrape(task);
  } else if (websiteApi) {
    extractedMatches = await handleExtractMainApi(task);
  }

  if (websiteScrape && !task.fixtures) extractedMatches = await upcomingFixtures(extractedMatches);
  if (websiteApi) extractedMatches = extractedMatches.filter(item => !item.startTime || Date.parse(item.startTime)>Date.now());

  if (!websiteScrape && !websiteApi) {
    logger.warn("EXTRACT_MAIN skipped: no website_infos row for this URL.", { websiteUrl });
    return;
  }

  if (extractedMatches.length === 0) {
    logger.warn("EXTRACT_MAIN skipped: no matches found for this URL.", {
      websiteUrl
    });
    return;
  }

  await replaceMatchWebsiteInfos(
    websiteUrl,
    extractedMatches.map((item) => ({
      name: item.matchName,
      url: item.matchUrl,
      startTime: item.startTime || null
    }))
  );

  const validNames = extractedMatches.map((item) => item.matchName);
  await deleteStaleMatches(websiteUrl, validNames);

  const websites = await listWebsites();
  const matchedSite = await findWebsiteByUrlAny(websiteUrl);
  const asBaseline = matchedSite?.type === "B" ? matchedSite : null;
  const baselineComparisons = asBaseline?.comparison_website_list
    ? asBaseline.comparison_website_list.split(",").map((item) => item.trim()).filter(Boolean)
    : [];
  const tabMatchesListed = (tabUrl, listedUrl) => {
    if (!tabUrl || !listedUrl) return false;
    if (tabUrl === listedUrl) return true;
    const root = listedUrl.replace(/\/+$/, "");
    return tabUrl.startsWith(`${root}/`);
  };
  const withComparisonToThis = websites
    .filter((site) => site.type === "B")
    .filter((site) =>
      (site.comparison_website_list || "")
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean)
        .some((c) => tabMatchesListed(websiteUrl, c))
    )
    .map((site) => site.url);

  for (const match of extractedMatches) {
    for (const comparisonUrl of baselineComparisons) {
      await upsertMatchRecord({
        baselineUrl: websiteUrl,
        comparisonUrl,
        name: match.matchName,
        baselineMatchUrl: match.matchUrl,
        comparisonMatchUrl: ""
      });
    }

    for (const baselineUrl of withComparisonToThis) {
      await upsertMatchRecord({
        baselineUrl,
        comparisonUrl: websiteUrl,
        name: match.matchName,
        baselineMatchUrl: "",
        comparisonMatchUrl: match.matchUrl
      });
    }
  }
}

async function handleExtractSubScrape(task) {
  const websiteUrl = task.note;
  const scraped = await getScrapedByUrl(websiteUrl);
  if (!scraped) {
    logger.warn("EXTRACT_SUB skipped: no scraped payload for this URL.", { websiteUrl });
    return [];
  }
  const detailed = extractDetailFromWebsite(scraped.result, websiteUrl);
  return {items:Array.isArray(detailed) ? detailed : [],at:scraped.timestamp};
}

async function handleExtractSubApi(task) {
  const websiteUrl = task.note;
  const detailed = await extractDetailFromAPI(websiteUrl);
  if (!Array.isArray(detailed)) return null;
  const list = detailed;
  const record = await upsertScrapedInfo({
    url: websiteUrl,
    data: JSON.stringify(list),
    timestamp: new Date().toISOString()
  });
  return record ? {items:list,at:record.timestamp} : null;
}

async function handleExtractSub(task) {
  const websiteUrl = task.note;
  let batch;

  const mainWebsite = await findMainWebsiteByUrl(websiteUrl);
  const mainWebsiteUrl = mainWebsite?.website || websiteUrl;
  const websiteScrape = await findWebsiteByUrl(mainWebsiteUrl, ScrapeTypes.SCRAPE);
  const websiteApi = await findWebsiteByUrl(mainWebsiteUrl, ScrapeTypes.API);

  if (websiteScrape) {
    batch = await handleExtractSubScrape(task);
  } else if (websiteApi) {
    batch = await handleExtractSubApi(task);
  }

  if (!websiteScrape && !websiteApi) {
    logger.warn("EXTRACT_SUB skipped: no website_infos row for this URL.", { websiteUrl });
    return;
  }

  const detailed=batch?.items ?? [];
  if (detailed.length === 0) {
    logger.warn("EXTRACT_SUB skipped: no details found for this URL.", { websiteUrl });
    return;
  }

  const rows = detailed
    .map((item) => ({
      url: typeof item?.url === "string" ? item.url.trim() : "",
      category: typeof item?.category === "string" ? item.category.trim() : "",
      value: Number(item?.value)
    }))
    .filter((item) => item.url===websiteUrl && item.category && Number.isFinite(item.value) && item.value>1);

  const dropped = detailed.length - rows.length;
  if (dropped > 0) {
    logger.warn("EXTRACT_SUB dropped invalid odd rows before upsert.", {
      websiteUrl,
      inputCount: detailed.length,
      validCount: rows.length,
      dropped
    });
  }

  if (!rows.length) {
    logger.warn("EXTRACT_SUB skipped: no valid odd rows after validation.", { websiteUrl });
    return;
  }

  await upsertOddInfos(rows,batch.at);
}

async function handleCompareMatch(task) {
  const matchInfo = await getMatchById(task.note);
  if (!matchInfo) return;
  const nowMs = Date.now();
  const maxAgeMs = 300 * 1000;
  const isFreshOdd = (item) => {
    const ts = new Date(item?.timestamp).getTime();
    if (!Number.isFinite(ts)) return false;
    return ts <= nowMs+5000 && nowMs-ts <= maxAgeMs && Number.isFinite(item.value) && item.value>1;
  };

  const baselineList = (await getOddsByUrl(matchInfo.baseline_match_url)).filter(isFreshOdd);
  const comparisonList = (await getOddsByUrl(matchInfo.comparison_match_url)).filter(isFreshOdd);

  const byCategory = new Map();
  for (const item of comparisonList) {
    byCategory.set(item.category, item);
  }

  for (const baselineItem of baselineList) {
    const comparisonItem = byCategory.get(baselineItem.category);
    if (!comparisonItem) continue;
    if (baselineItem.value === 0) {
      await insertAlert({
        type: "compare_skip_zero_baseline",
        name: matchInfo.name,
        category: baselineItem.category
      });
      continue;
    }

    const arbitrage = (comparisonItem.value / baselineItem.value) * 100;
    await upsertComparedInfo({
      name: matchInfo.name,
      baselineMatchUrl: matchInfo.baseline_match_url,
      comparisonMatchUrl: matchInfo.comparison_match_url,
      category: baselineItem.category,
      baselineValue: baselineItem.value,
      baselineTimestamp: baselineItem.timestamp,
      comparisonValue: comparisonItem.value,
      comparisonTimestamp: comparisonItem.timestamp,
      arbitrage
    });
  }

  await markMatchCompared(matchInfo.id);
}

parentPort.on("message", async (task) => {
  try {
    switch (task.type) {
      case TaskTypes.EXTRACT_MAIN_WEBSITE:
        await handleExtractMain(task);
        break;
      case TaskTypes.EXTRACT_SUB_WEBSITE:
        await handleExtractSub(task);
        break;
      case TaskTypes.COMPARE_MATCH_DETAIL:
        await handleCompareMatch(task);
        break;
      default:
        break;
    }
    parentPort.postMessage({ type: "done" });
  } catch (error) {
    parentPort.postMessage({
      type: "error",
      task,
      error: error.message
    });
  }
});
