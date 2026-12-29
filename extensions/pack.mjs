// Private extension packages are never copied into the public frontend build.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("./", import.meta.url));
const out = path.resolve(root, "../backend/data/extension-pack");
const config = path.resolve(root, "../.env");
if (fs.existsSync(config)) process.loadEnvFile(config);
await import("../backend/src/common/config/env.js");
process.umask(0o077);

const EXTENSIONS = [
  {
    id: "sportsbook",
    dir: "fanduel",
    zip: "fanduel-sportsbook-extension.zip",
    title: "FanDuel Sportsbook extension",
    subProject: "Sportsbook and both Tipico phases",
    note: "Reads NBA pages and rotates one inactive tab for Rebounds, Assists and PRA. Used by both Sportsbook and Tipico pages (the FanDuel side). Stake needs no extension: the server reads Stake's API.",
    keys: { CONTROL_KEY: "EXTENSION_CONTROL_KEY" }
  },
  {
    id: "tipico",
    dir: "tipico",
    zip: "tipico-extension.zip",
    title: "Tipico extension",
    subProject: "Tipico · Phase 1 and Phase 2",
    note: "Reads Tipico's NBA pages and sends available full-game player markets, including points, rebounds, assists and PRA. Run it on a computer in Germany or Austria.",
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
    fs.copyFileSync(path.join(root, "common", "remote.js"), path.join(copy, "remote.js"));
    const configPath = path.join(copy, "config.js");
    fs.writeFileSync(configPath, fillKeys(fs.readFileSync(configPath, "utf8"), ext.keys, ext.dir));
    const { API_BASE } = await import(pathToFileURL(configPath).href);
    // python3's zipfile module: no zip package needed on the server.
    execFileSync("python3", ["-m", "zipfile", "-c", path.join(out, ext.zip + ".next"), folder], { cwd: tmp });
    fs.renameSync(path.join(out, ext.zip + ".next"), path.join(out, ext.zip));
    const files = fs.readdirSync(copy).sort().map((name) => {
      const text = fs.readFileSync(path.join(copy, name), "utf8");
      return { name, size: Buffer.byteLength(text), text };
    });
    packed.push({ id: ext.id, title: ext.title, subProject: ext.subProject, note: ext.note, zip: ext.zip, folder, apiBase: API_BASE, files });
    console.log(`Packed ${files.length} files of ${ext.dir} into backend/data/extension-pack/${ext.zip} (sends to ${API_BASE})`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
fs.writeFileSync(path.join(out, "files.json.next"), JSON.stringify({ builtAt: Date.now(), extensions: packed }));
fs.renameSync(path.join(out, "files.json.next"), path.join(out, "files.json"));
