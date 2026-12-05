// Packs the browser extensions for the admin's Extension page:
//   frontend/dist/extension-pack/{sportbet-extension.zip, tipico-extension.zip, files.json}
// The output lives in dist/, which is not in git; the BetBurger server serves it to the admin only.
// The Tipico collector's key (TIPICO_COLLECTOR_KEY in .env) is written into its config.js in the zip only.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const out = path.join(root, "frontend", "dist", "extension-pack");
if (fs.existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));

const EXTENSIONS = [
  {
    id: "sportsbook",
    dir: "extension",
    zip: "sportbet-extension.zip",
    title: "Sportsbook extension (FanDuel + Stake)",
    subProject: "Fanduel Comparing · Sportsbook",
    note: "Opens FanDuel's NBA pages and sends their odds to the server."
  },
  {
    id: "tipico",
    dir: "extension-tipico",
    zip: "tipico-extension.zip",
    title: "Tipico collector",
    subProject: "Fanduel Comparing · Tipico",
    note: "Opens Tipico's NBA pages and sends player points, Double-Double and Triple-Double prices. Run it on a computer in Germany or Austria.",
    config: (text) => {
      const key = process.env.TIPICO_COLLECTOR_KEY ?? "";
      if (!key) console.warn("TIPICO_COLLECTOR_KEY is not set in .env: the Tipico collector will not be able to send data.");
      return text.replace(/export const COLLECTOR_KEY = ".*";/, `export const COLLECTOR_KEY = ${JSON.stringify(key)};`);
    }
  }
];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pack-ext-"));
const packed = [];
try {
  for (const ext of EXTENSIONS) {
    // Copy to a temp folder (named like the source, so the zip unpacks to that folder) and adjust config.js.
    const copy = path.join(tmp, ext.dir);
    fs.cpSync(path.join(root, ext.dir), copy, { recursive: true });
    const configPath = path.join(copy, "config.js");
    if (ext.config) fs.writeFileSync(configPath, ext.config(fs.readFileSync(configPath, "utf8")));
    const { API_BASE } = await import(pathToFileURL(configPath).href);
    // python3's zipfile module: no zip package needed on the server.
    execFileSync("python3", ["-m", "zipfile", "-c", path.join(out, ext.zip), ext.dir], { cwd: tmp });
    const files = fs.readdirSync(copy).sort().map((name) => {
      const text = fs.readFileSync(path.join(copy, name), "utf8");
      return { name, size: Buffer.byteLength(text), text };
    });
    packed.push({ id: ext.id, title: ext.title, subProject: ext.subProject, note: ext.note, zip: ext.zip, folder: ext.dir, apiBase: API_BASE, files });
    console.log(`Packed ${files.length} files of ${ext.dir} into frontend/dist/extension-pack/${ext.zip} (sends to ${API_BASE})`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
fs.writeFileSync(path.join(out, "files.json"), JSON.stringify({ builtAt: Date.now(), extensions: packed }));
