import express from 'express';
import { createAlertRouter } from './routes/alertRouter.js';
import { createDashboardRouter } from './routes/dashboardRouter.js';
import { createSettingRouter } from './routes/settingRouter.js';

export function sportsbookRouter() {
  const router = express.Router();
  router.use('/dashboard', createDashboardRouter());
  router.use('/alert', createAlertRouter());
  router.use('/setting', createSettingRouter());
  return router;
}
