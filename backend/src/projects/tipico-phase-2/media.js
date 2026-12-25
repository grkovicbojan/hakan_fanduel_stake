import { createHash, randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import express from "express";
import { pool } from "../../common/db/pool.js";
import { one, tx } from "../../common/db/portal.js";
import { chunkBytes, maxMediaBytes, maxMediaMiB, telegramBytes } from "../../../../shared/media.mjs";
import { personal } from "./personal.js";
import { priceRow } from "../../../../shared/marketRules.mjs";
import { message, telegram } from "./notify.js";

export const formats = { "image/png": "png", "image/jpeg": "jpg", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm" };
export const maxBytes = maxMediaBytes;

export function mediaMatches(mime, data) {
  if (mime === "image/png") return data.subarray(0,8).toString("hex") === "89504e470d0a1a0a";
  if (mime === "image/jpeg") return data.subarray(0,3).toString("hex") === "ffd8ff";
  if (mime === "video/webm") return data.subarray(0,4).toString("hex") === "1a45dfa3";
  return ["video/mp4", "video/quicktime"].includes(mime) && data.subarray(4,8).toString() === "ftyp";
}

export function mobile(req) {
  return /iPhone|iPod|Android.*Mobile|Windows Phone/i.test(req.get("user-agent") ?? "");
}

// Existing uploads may have an original bytea prefix (or the whole file).
// Keep it in place. New chunks are immutable and read in bounded batches.
async function* originalParts(db, file) {
  let offset = 0;
  while (offset < file.prefix) {
    const part = await one(db, "SELECT substring(original FROM $2 FOR $3) AS bytes FROM p2_media WHERE id=$1",
      [file.id, offset + 1, chunkBytes]);
    if (!part?.bytes.length) throw Error("Missing original data");
    offset += part.bytes.length;
    yield part.bytes;
  }
  while (offset < file.size) {
    const { rows } = await db.query(`SELECT byte_offset,bytes FROM p2_media_chunks
      WHERE media_id=$1 AND byte_offset >= $2 ORDER BY byte_offset LIMIT 4`, [file.id,offset]);
    if (!rows.length) throw Error("Missing media chunk");
    for (const row of rows) {
      if (row.byte_offset !== offset || offset + row.bytes.length > file.size) throw Error("Invalid media sequence");
      offset += row.bytes.length;
      yield row.bytes;
    }
  }
}

async function appendChunk(client, account, id, offset, chunk) {
  const file = await one(client, `SELECT id,mime,size,sha256,octet_length(original) AS prefix
    FROM p2_media WHERE id=$1 AND account=$2 FOR UPDATE`, [id,account]);
  if (!file) return { status:404, message:"Upload not found." };
  const end = offset + chunk.length;
  if (end > file.size || end > maxBytes) return { status:413, message:"Chunk exceeds the declared file size." };

  // Look up the tail after acquiring the lock, so concurrent retries see the
  // committed offset. A lost response can be retried without duplicating bytes.
  const tail = await one(client, `SELECT byte_offset + octet_length(bytes) AS received
    FROM p2_media_chunks WHERE media_id=$1 ORDER BY byte_offset DESC LIMIT 1`, [id]);
  const received = tail?.received ?? file.prefix;
  if (offset < received) {
    const same = await one(client, `SELECT 1 FROM p2_media_chunks
      WHERE media_id=$1 AND byte_offset=$2 AND bytes=$3`, [id,offset,chunk]);
    if (same) return { offset:end, sha256:end === file.size ? file.sha256 : undefined };
  }
  if (offset !== received || file.sha256) return { status:409, message:"Upload offset or content does not match." };

  await client.query("INSERT INTO p2_media_chunks(media_id,byte_offset,bytes) VALUES ($1,$2,$3)", [id,offset,chunk]);
  if (end !== file.size) return { offset:end };

  // Publish the file only after hashing every stored byte, including legacy
  // prefixes and chunks written before a server restart.
  const hash = createHash("sha256");
  const header = Buffer.alloc(8);
  let copied = 0;
  for await (const part of originalParts(client,file)) {
    if (copied < header.length) {
      copied += part.copy(header,copied);
      if (copied === header.length && !mediaMatches(file.mime,header)) {
        await client.query("DELETE FROM p2_media WHERE id=$1 AND account=$2 AND sha256 IS NULL", [id,account]);
        return { status:400, message:"The file contents do not match the selected media format." };
      }
    }
    hash.update(part);
  }
  const digest = hash.digest("hex");
  await client.query("UPDATE p2_media SET sha256=$1 WHERE id=$2 AND account=$3 AND sha256 IS NULL", [digest,id,account]);
  return { offset:end, sha256:digest };
}

// Only metadata and original bytes cross this boundary. No sportsbook credentials,
// device control, or bet execution permissions belong to the evidence service.
export function mountMedia(router, route, share = telegram, bots) {
  router.get("/media", route(async (req, res) => {
    const { rows } = await pool.query(`SELECT id,snapshot,captured_at,created_at,mime,scene,size,sha256 FROM p2_media
      WHERE account=$1 AND sha256 IS NOT NULL ORDER BY created_at DESC`, [req.account]);
    res.json(rows);
  }));

  router.post("/media", route(async (req, res) => {
    const { key, changedAt, mime, size, capturedAt, scene, confirmed } = req.body;
    if (!mobile(req) || confirmed !== true) return res.status(403).json({ message: "Confirm the original on your smartphone." });
    if (size > maxBytes) return res.status(413).json({ message: `Choose a file up to ${maxMediaMiB} MB.` });
    if (!Object.hasOwn(formats, mime) || !Number.isInteger(size) || size < 8 ||
        !["Game", "Open bet slip", "Betting process"].includes(scene) || !Number.isFinite(Date.parse(capturedAt)) ||
        Date.parse(capturedAt) > Date.now() + 60000 || !Number.isFinite(Date.parse(changedAt))) {
      return res.status(400).json({ message: "Check the capture time, file format and size." });
    }
    await pool.query("DELETE FROM p2_media WHERE sha256 IS NULL AND created_at < now()-interval '1 day'");
    const id = randomUUID();
    const {rules} = await personal(req.account);
    const { rowCount } = await pool.query(`INSERT INTO p2_media(id,account,snapshot,captured_at,mime,scene,size)
      SELECT $1,$2,data || jsonb_build_object('detectedAt',changed_at,'savedRules',$9::jsonb),$3,$4,$5,$6 FROM p2_results
      WHERE key=$7 AND changed_at=$8 AND data->'model'='null'::jsonb`,
      [id,req.account,capturedAt,mime,scene,size,key,changedAt,rules]);
    if (!rowCount) return res.status(409).json({ message: "The quote has changed. Check the original before linking it." });
    res.json({ id });
  }));

  router.post("/media/:id/chunk", express.raw({ type:"application/octet-stream", limit:chunkBytes, inflate:false }), route(async (req,res) => {
    if (!mobile(req)) return res.sendStatus(403);
    let offset, chunk;
    if (Buffer.isBuffer(req.body)) {
      if (typeof req.query.offset !== "string" || !/^\d+$/.test(req.query.offset)) return res.sendStatus(400);
      offset = Number(req.query.offset);
      chunk = req.body;
    } else {
      // Older pages already open on phones send 512 KiB base64 chunks.
      const { bytes } = req.body;
      offset = req.body.offset;
      if (typeof bytes !== "string" || bytes.length > 720000 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(bytes)) return res.sendStatus(400);
      chunk = Buffer.from(bytes,"base64");
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || !chunk.length || chunk.length > chunkBytes) return res.sendStatus(400);
    const result = await tx(pool, client => appendChunk(client,req.account,req.params.id,offset,chunk));
    if (result.status) return res.status(result.status).json({ message:result.message });
    res.json(result);
  }));

  const getFile = req => one(pool, `SELECT id,snapshot,captured_at,mime,scene,size,octet_length(original) AS prefix
    FROM p2_media WHERE id=$1 AND account=$2 AND sha256 IS NOT NULL`, [req.params.id,req.account]);
  router.get("/media/:id", route(async (req, res) => {
    const file = await getFile(req);
    if (!file) return res.sendStatus(404);
    res.attachment(file.id + "." + formats[file.mime]).type(file.mime).set("Content-Length",String(file.size));
    await pipeline(originalParts(pool,file),res);
  }));
  router.post("/media/:id/share", route(async (req, res) => {
    if (!req.admin || req.body.confirmed !== true) return res.sendStatus(403);
    const file = await getFile(req);
    if (!file) return res.sendStatus(404);
    if (file.size > telegramBytes) return res.status(413).json({ message:"Telegram allows files up to 50 MB. Download the original instead." });
    const premium=req.body.channel==="premium";
    const rules=bots ? await bots.shareRules(req.body.channel,file.snapshot.savedRules) : premium ? undefined : file.snapshot.savedRules;
    const quote=priceRow(file.snapshot,rules ?? undefined);
    if (premium && (!quote.relevant || !quote.equal)) return res.status(409).json({message:"Outside the Premium rules."});
    const parts = [];
    for await (const part of originalParts(pool,file)) parts.push(part);
    const caption = message({ row: quote, at: file.captured_at }).text;
    await share(req.body.channel, file.scene + " · Smartphone\n" + caption, { ...file, original:Buffer.concat(parts), ext:formats[file.mime] }, quote.player);
    res.json({ sent: true });
  }));
}
