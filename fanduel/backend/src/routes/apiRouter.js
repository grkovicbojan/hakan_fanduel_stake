import express from "express";
import { TaskTypes } from "../orchestrator/taskQueue.js";
import { upsertScrapedInfo } from "../db/scrapedRepo.js";
import { findWebsiteByUrl, findWebsiteByUrlAny, ScrapeTypes } from "../db/websiteRepo.js";
import { getUniqueMatchUrlsForWebsite } from "../db/matchRepo.js";
import { isStakeHostUrl } from "../lib/stakeHosts.js";
import { ingestFanduelScrape } from "../lines/router.js";
import { logger } from "../lib/logger.js";

export function createApiRouter({ queue }) {
  const router = express.Router();

  router.post("/health", async (req, res) => {
    res.json({ data: "ok" });
  });

  router.post("/scrape", async (req, res, next) => {
    try {
      const { type, url, data, timestamp } = req.body;
      if (!type || !url || !data || !timestamp) {
        const missing = Object.entries({ type, url, data, timestamp }).filter(([, v]) => !v).map(([k]) => k);
        logger.warn("SCRAPE refused: missing fields", { type, url, missing });
        return res.status(400).json({ result: "invalid", message: "Missing required fields." });
      }

      const website = await findWebsiteByUrl(url, ScrapeTypes.SCRAPE);
      if (type == "M" && !website) {
        logger.warn("SCRAPE refused: this main address is not in Settings (website_infos)", { url });
        return res.status(404).json({ result: "not_found", message: "Website not found." });
      }

      const record = await upsertScrapedInfo({
        url,
        data,
        timestamp: new Date(timestamp).toISOString()
      });

      if (!record) {
        return res.json({ result: "invalid" });
      }

      // Line comparison (Tipico page): its own tables; errors are logged there and never affect this reply.
      if (type === "S") ingestFanduelScrape(url, data)?.catch(() => {});

      if (type === "M") {
        queue.push({ type: TaskTypes.EXTRACT_MAIN_WEBSITE, note: url });
      } else if (type === "S") {
        queue.push({ type: TaskTypes.EXTRACT_SUB_WEBSITE, note: url });
      }

      if (type === "S") {
        return res.json({ result: "ok" });
      }

      const rawUrls = await getUniqueMatchUrlsForWebsite(url);
      const urls = [];
      for (const u of rawUrls) {
        if (!isStakeHostUrl(u)) {
          urls.push(u);
          continue;
        }
        const stakeSite = await findWebsiteByUrlAny(u);
        if (stakeSite && Number(stakeSite.scrape_type) === ScrapeTypes.API) continue;
        urls.push(u);
      }

      return res.json({
        result: "ok",
        intervals: {
          scrapeInterval: website?.scrape_interval ?? 10,
          refreshInterval: website?.refresh_interval ?? 300
        },
        urls
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
