import { query } from "../../../common/db/pool.js";

export async function upsertOddInfos(items, observedAt = new Date()) {
  if (!items?.length) return;
  const safeItems = items.filter(
    (item) =>
      item &&
      typeof item.url === "string" &&
      item.url.trim() !== "" &&
      typeof item.category === "string" &&
      item.category.trim() !== "" &&
      Number.isFinite(Number(item.value)) && Number(item.value)>1
  );
  if (!safeItems.length) return;
  const byKey = new Map();
  for (const item of safeItems) {
    const url = item.url.trim();
    const category = item.category.trim();
    const value = Number(item.value);
    byKey.set(`${url}||${category}`, { url, category, value });
  }
  const dedupedItems = [...byKey.values()];
  if (!dedupedItems.length) return;

  const values = [observedAt];
  const placeholders = dedupedItems
    .map((item, index) => {
      const base = index * 3 + 1;
      values.push(item.url, item.category, item.value);
      return `($${base + 1}, $${base + 2}, $${base + 3}, $1::timestamptz)`;
    })
    .join(", ");
  await query(
    `INSERT INTO odd_infos (url, category, value, timestamp)
     VALUES ${placeholders}
     ON CONFLICT (url, category)
     DO UPDATE SET value = EXCLUDED.value, timestamp = EXCLUDED.timestamp WHERE odd_infos.timestamp<=EXCLUDED.timestamp`,
    values
  );
}

export async function getOddsByUrl(url) {
  const { rows } = await query(
    `SELECT url, category, value, timestamp
     FROM odd_infos
     WHERE url = $1 AND value>1 AND value<'Infinity'::float8
       AND timestamp = (SELECT max(timestamp) FROM odd_infos WHERE url=$1)
       AND NOT EXISTS (SELECT 1 FROM scraped_infos s WHERE s.url=$1 AND date_trunc('milliseconds',s.timestamp)>odd_infos.timestamp)`,
    [url]
  );
  return rows;
}
