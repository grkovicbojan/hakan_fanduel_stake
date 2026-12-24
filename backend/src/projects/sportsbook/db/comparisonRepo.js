import { env } from "../../../common/config/env.js";
import { query } from "../../../common/db/pool.js";

export async function upsertComparedInfo(item) {
  const {
    name,
    baselineMatchUrl,
    comparisonMatchUrl,
    category,
    baselineValue,  
    baselineTimestamp,  
    comparisonValue,
    comparisonTimestamp,
    arbitrage
  } = item;

  await query(
    `INSERT INTO compared_infos (
       name, baseline_match_url, comparison_match_url, category,
       baseline_value, baseline_timestamp, comparison_value, comparison_timestamp, arbitrage, timestamp, updated_time
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
     ON CONFLICT (name, baseline_match_url, comparison_match_url, category)
     DO UPDATE
     SET baseline_value = EXCLUDED.baseline_value,
         comparison_value = EXCLUDED.comparison_value,
         arbitrage = EXCLUDED.arbitrage,
         baseline_timestamp = EXCLUDED.baseline_timestamp,
         comparison_timestamp = EXCLUDED.comparison_timestamp,
         updated_time = NOW()
     WHERE compared_infos.baseline_timestamp<=EXCLUDED.baseline_timestamp
       AND compared_infos.comparison_timestamp<=EXCLUDED.comparison_timestamp`,
    [name, baselineMatchUrl, comparisonMatchUrl, category, baselineValue, baselineTimestamp, comparisonValue, comparisonTimestamp, arbitrage]
  );
}

export async function getDashboardRows(thresholdPercent = 0) {
  const threshold = Number.isFinite(Number(thresholdPercent))
    ? Math.max(0, Number(thresholdPercent)) + 100
    : 100;
  const timeFilter = env.disableOdds10mDeadline ? "" : `
     AND c.updated_time > NOW() - INTERVAL '10 minutes'
     AND c.baseline_timestamp > NOW() - INTERVAL '10 minutes'
     AND c.comparison_timestamp > NOW() - INTERVAL '10 minutes'`;
  // A missing or changed category must stop showing immediately. A fresh
  // timestamp on an older comparison is not evidence of a current quote.
  const { rows } = await query(
    `SELECT c.*,coalesce(
       (SELECT min(start_time) FROM match_website_infos WHERE url=c.baseline_match_url AND start_time<>timestamp),
       (SELECT min(start_time) FROM match_website_infos WHERE url=c.comparison_match_url AND start_time<>timestamp)
     ) AS start_time
     FROM compared_infos c
     JOIN odd_infos b ON b.url=c.baseline_match_url AND b.category=c.category AND b.value=c.baseline_value
     JOIN odd_infos t ON t.url=c.comparison_match_url AND t.category=c.category AND t.value=c.comparison_value
     JOIN scraped_infos sb ON sb.url=b.url AND b.timestamp>=date_trunc('milliseconds',sb.timestamp)
     JOIN scraped_infos st ON st.url=t.url AND t.timestamp>=date_trunc('milliseconds',st.timestamp)
     WHERE c.arbitrage>$1 AND b.value>1 AND t.value>1 AND c.arbitrage<'Infinity'::float8
       AND EXISTS (SELECT 1 FROM match_infos m WHERE m.name=c.name
         AND m.baseline_match_url=b.url AND m.comparison_match_url=t.url)
       AND NOT EXISTS (SELECT 1 FROM match_website_infos m WHERE m.url IN (b.url,t.url)
         AND m.start_time<>m.timestamp AND m.start_time<=now())
       AND NOT EXISTS (SELECT 1 FROM line_scans s JOIN line_games g USING(book,game_id)
         WHERE g.page_url IN (b.url,t.url) AND s.live_at IS NOT NULL)
     ${timeFilter}
     ORDER BY c.arbitrage DESC,c.updated_time DESC`,
    [threshold]
  );
  return rows;
}
