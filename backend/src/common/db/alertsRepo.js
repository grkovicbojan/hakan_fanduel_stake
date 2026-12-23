import { logger } from "../lib/logger.js";
import { query } from "./pool.js";

/**
 * Saves an alert row. Never throws: it is called from error handlers, and a database that is down
 * must not turn one error into a crash of the whole server.
 */
export async function insertAlert(alertData) {
  try {
    await query(
      `INSERT INTO alert_infos (alert_data, timestamp)
       VALUES ($1::jsonb, NOW())`,
      [JSON.stringify(alertData)]
    );
  } catch (error) {
    logger.error("Could not save alert", { error: error.message, alert: alertData });
  }
}

export async function getAlertsPage(limit = 50, page = 1) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 500));
  const safePage = Math.max(1, Number(page) || 1);
  const offset = (safePage - 1) * safeLimit;

  const [{ rows: countRows }, { rows }] = await Promise.all([
    query(`SELECT COUNT(*)::int AS total FROM alert_infos`),
    query(
      `SELECT id, alert_data, timestamp
       FROM alert_infos
       ORDER BY timestamp DESC
       LIMIT $1 OFFSET $2`,
      [safeLimit, offset]
    )
  ]);

  return {
    rows,
    total: countRows[0]?.total ?? 0,
    page: safePage,
    pageSize: safeLimit
  };
}
