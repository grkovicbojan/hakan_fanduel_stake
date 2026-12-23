import { createHash, randomUUID } from "node:crypto";
import { pool } from "../../common/db/pool.js";
import { message, telegram } from "./notify.js";

export const formats = { "image/png": "png", "image/jpeg": "jpg", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm" };
export const maxBytes = 45 * 1024 * 1024;
export function mediaMatches(mime, data) {
  if (mime === "image/png") return data.subarray(0,8).toString("hex") === "89504e470d0a1a0a";
  if (mime === "image/jpeg") return data.subarray(0,3).toString("hex") === "ffd8ff";
  if (mime === "video/webm") return data.subarray(0,4).toString("hex") === "1a45dfa3";
  return ["video/mp4", "video/quicktime"].includes(mime) && data.subarray(4,8).toString() === "ftyp";
}

export function mobile(req) {
  return /iPhone|iPod|Android.*Mobile|Windows Phone/i.test(req.get("user-agent") ?? "");
}

// Only metadata and original bytes cross this boundary. No sportsbook credentials,
// device control, or bet execution permissions belong to the evidence service.
export function mountMedia(router, route) {
  router.get("/media", route(async (req, res) => {
    const { rows } = await pool.query(`SELECT id,snapshot,captured_at,created_at,mime,scene,size,sha256 FROM p2_media
      WHERE account=$1 AND sha256 IS NOT NULL ORDER BY created_at DESC`, [req.account]);
    res.json(rows);
  }));

  router.post("/media", route(async (req, res) => {
    const { key, changedAt, mime, size, capturedAt, scene, confirmed } = req.body;
    if (!mobile(req) || confirmed !== true) return res.status(403).json({ message: "Confirm the original on your smartphone." });
    if (!Object.hasOwn(formats, mime) || !Number.isInteger(size) || size < 8 || size > maxBytes ||
        !["Game", "Open bet slip", "Betting process"].includes(scene) || !Number.isFinite(Date.parse(capturedAt)) ||
        Date.parse(capturedAt) > Date.now() + 60000 || !Number.isFinite(Date.parse(changedAt))) {
      return res.status(400).json({ message: "Check the capture time, format and size (45 MB maximum)." });
    }
    await pool.query("DELETE FROM p2_media WHERE sha256 IS NULL AND created_at < now()-interval '1 day'");
    const id = randomUUID();
    const { rowCount } = await pool.query(`INSERT INTO p2_media(id,account,snapshot,captured_at,mime,scene,size)
      SELECT $1,$2,data || jsonb_build_object('detectedAt',changed_at),$3,$4,$5,$6 FROM p2_results
      WHERE key=$7 AND changed_at=$8 AND data->'model'='null'::jsonb`,
      [id,req.account,capturedAt,mime,scene,size,key,changedAt]);
    if (!rowCount) return res.status(409).json({ message: "The quote has changed. Check the original before linking it." });
    res.json({ id });
  }));

  router.post("/media/:id/chunk", route(async (req, res) => {
    const { offset, bytes } = req.body;
    if (!mobile(req) || !Number.isInteger(offset) || typeof bytes !== "string" || !bytes.length || bytes.length > 720000 ||
        !/^[a-zA-Z0-9+/]+={0,2}$/.test(bytes)) return res.sendStatus(400);
    const chunk = Buffer.from(bytes, "base64");
    const { rows: [file] } = await pool.query(`UPDATE p2_media SET original=original || $1::bytea
      WHERE id=$2 AND account=$3 AND sha256 IS NULL AND octet_length(original)=$4 AND $4::int+$5::int<=size
      RETURNING mime,size,CASE WHEN octet_length(original)=size THEN original END AS complete`,
      [chunk,req.params.id,req.account,offset,chunk.length]);
    if (!file) return res.sendStatus(409);
    if (!file.complete) return res.json({ offset: offset + chunk.length });
    if (!mediaMatches(file.mime, file.complete)) {
      await pool.query("DELETE FROM p2_media WHERE id=$1 AND account=$2 AND sha256 IS NULL", [req.params.id, req.account]);
      return res.status(400).json({ message: "The file contents do not match the selected media format." });
    }
    const digest = createHash("sha256").update(file.complete).digest("hex");
    await pool.query("UPDATE p2_media SET sha256=$1 WHERE id=$2 AND account=$3 AND sha256 IS NULL", [digest,req.params.id,req.account]);
    res.json({ offset: file.size, sha256: digest });
  }));

  const getFile = async req => (await pool.query("SELECT * FROM p2_media WHERE id=$1 AND account=$2 AND sha256 IS NOT NULL",
    [req.params.id,req.account])).rows[0];
  router.get("/media/:id", route(async (req, res) => {
    const file = await getFile(req);
    if (!file) return res.sendStatus(404);
    res.attachment(file.id + "." + formats[file.mime]).type(file.mime).send(file.original);
  }));
  router.post("/media/:id/share", route(async (req, res) => {
    if (!req.admin || req.body.confirmed !== true) return res.sendStatus(403);
    const file = await getFile(req);
    if (!file) return res.sendStatus(404);
    const caption = message({ row: file.snapshot, at: file.captured_at }).text;
    await telegram(req.body.channel, file.scene + " · Smartphone\n" + caption, { ...file, ext: formats[file.mime] });
    res.json({ sent: true });
  }));
}
