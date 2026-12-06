// Packs the browser extensions for the admin's Extension page:
//   frontend/dist/extension-pack/{fanduel-sportsbook-extension.zip, tipico-extension.zip, files.json}
// The output lives in dist/, which is not in git; the BetBurger server serves it to the admin only.
// Each zip also gets extension-common/remote.js (the admin's start/stop control), and the keys from .env
// are written into its config.js (only in the zip; the copies in git stay empty).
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
    zip: "fanduel-sportsbook-extension.zip",
    title: "FanDuel Sportsbook extension",
    subProject: "Fanduel Comparing · Sportsbook",
    note: "Reads FanDuel's NBA pages. Used by both Sportsbook and Tipico pages (the FanDuel side). Stake needs no extension: the server reads Stake's API.",
    keys: { CONTROL_KEY: "EXTENSION_CONTROL_KEY" }
  },
  {
    id: "tipico",
    dir: "extension-tipico",
    zip: "tipico-extension.zip",
    title: "Tipico extension",
    subProject: "Fanduel Comparing · Tipico",
    note: "Reads Tipico's NBA pages and sends player points, Double-Double and Triple-Double prices. Run it on a computer in Germany or Austria.",
    keys: { COLLECTOR_KEY: "TIPICO_COLLECTOR_KEY", CONTROL_KEY: "EXTENSION_CONTROL_KEY" }
  }
];

/** Writes each key from .env into config.js's `export const NAME = "";` line. */
function fillKeys(text, keys, dir) {
  for (const [name, envName] of Object.entries(keys)) {
    const line = new RegExp(`export const ${name} = ".*";`);
    if (!line.test(text)) throw new Error(`${dir}/config.js has no line: export const ${name} = "";`);
    const value = process.env[envName] ?? "";
    if (!value) console.warn(`${envName} is not set in .env: ${dir} will not work fully.`);
    text = text.replace(line, `export const ${name} = ${JSON.stringify(value)};`);
  }
  return text;
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pack-ext-"));
const packed = [];
try {
  for (const ext of EXTENSIONS) {
    // Copy to a temp folder named like the zip (tipico-extension.zip unpacks to tipico-extension/), then
    // add the shared file and the keys.
    const folder = ext.zip.replace(/\.zip$/, "");
    const copy = path.join(tmp, folder);
    fs.cpSync(path.join(root, ext.dir), copy, { recursive: true });
    fs.copyFileSync(path.join(root, "extension-common", "remote.js"), path.join(copy, "remote.js"));
    const configPath = path.join(copy, "config.js");
    fs.writeFileSync(configPath, fillKeys(fs.readFileSync(configPath, "utf8"), ext.keys, ext.dir));
    const { API_BASE } = await import(pathToFileURL(configPath).href);
    // python3's zipfile module: no zip package needed on the server.
    execFileSync("python3", ["-m", "zipfile", "-c", path.join(out, ext.zip), folder], { cwd: tmp });
    const files = fs.readdirSync(copy).sort().map((name) => {
      const text = fs.readFileSync(path.join(copy, name), "utf8");
      return { name, size: Buffer.byteLength(text), text };
    });
    packed.push({ id: ext.id, title: ext.title, subProject: ext.subProject, note: ext.note, zip: ext.zip, folder, apiBase: API_BASE, files });
    console.log(`Packed ${files.length} files of ${ext.dir} into frontend/dist/extension-pack/${ext.zip} (sends to ${API_BASE})`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
fs.writeFileSync(path.join(out, "files.json"), JSON.stringify({ builtAt: Date.now(), extensions: packed }));
