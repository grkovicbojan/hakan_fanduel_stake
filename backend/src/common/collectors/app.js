import cors from 'cors';
import express from 'express';
import { createApiRouter } from './scrape.js';
import { createTipicoCollector } from '../lines/collect.js';
import { createExtensionRouter } from '../extensions/router.js';
import { logger } from '../lib/logger.js';
import { insertAlert } from '../db/alertsRepo.js';

// This listener is for the browser extensions only. It does not mount any
// project read API, user administration, downloads or static files.
export function createCollectorApp(onScrape) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors());
  app.use(express.json({ limit: '20mb' }));
  app.use('/api', createApiRouter(onScrape));
  app.use('/lines', createTipicoCollector());
  app.use('/ext', createExtensionRouter({ heartbeatOnly: true }));
  app.use(async (error, req, res, next) => {
    logger.error('Collector request failed', { error: error.message });
    await insertAlert({ type: 'route_error', message: error.message });
    res.status(error.status || 500).json({ message: 'Collector request failed' });
  });
  return app;
}
