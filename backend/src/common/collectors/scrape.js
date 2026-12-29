import express from "express";
import { upsertScrapedInfo } from "../db/scrapedRepo.js";
import { findWebsiteByUrl, ScrapeTypes } from "../db/websiteRepo.js";
import { ingestFanduelScrape } from "../lines/collect.js";
import { fanduelNbaGame } from "../lines/normalize.js";
import { checkGame, recordScan } from "../lines/scans.js";
import { logger } from "../lib/logger.js";

export function createApiRouter(onScrape) {
  const router = express.Router();

  router.post("/health", async (req, res) => {
    res.json({ data: "ok" });
  });

  router.post("/scrape", async (req, res, next) => {
    try {
      const { type, url, data, timestamp } = req.body ?? {};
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

      if (!Number.isFinite(new Date(timestamp).getTime())) return res.status(400).json({result:"invalid"});
      const game = type === "S" && fanduelNbaGame(url);
      const at = new Date();
      if (game && !await checkGame("fanduel",game.gameId,data,at)) {
        return res.json({result:"ok",skipped:"Game closed"});
      }
      // Only full snapshots replace the other project's scrape. Fast updates
      // are serialized by the extension and only affect player markets.
      if (req.body.quick !== true || !game) {
        const record = await upsertScrapedInfo({url,data,timestamp:new Date(timestamp).toISOString()});
        if (!record) return res.json({result:"invalid"});
      }
      if (game) {
        const result = await ingestFanduelScrape(url, data, at, req.body.quick === true);
        if (!result && !String(data).includes('data-research-market="true"')) await recordScan("fanduel",game.gameId,"incomplete",new Date());
        if (result?.skipped || req.body.quick === true) {
          return res.json({ result: "ok", skipped: result?.skipped });
        }
      }
      const urls = await onScrape(type, url, data);
      if (type === "S") return res.json({ result: "ok" });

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
