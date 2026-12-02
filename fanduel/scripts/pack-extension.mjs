// Packs extension/ for the Extension page: frontend/dist/extension-pack/{sportbet-extension.zip, files.json}.
// The output lives in dist/, which is not in git; the BetBurger tool serves it behind its password.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const src = path.join(root, "extension");
const out = path.join(root, "frontend", "dist", "extension-pack");
const zip = "sportbet-extension.zip";

const { API_BASE } = await import(pathToFileURL(path.join(src, "config.js")).href);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
// python3's zipfile module: no zip package needed on the server. Entries are under extension/.
execFileSync("python3", ["-m", "zipfile", "-c", path.join(out, zip), "extension"], { cwd: root });

const files = fs.readdirSync(src).sort().map((name) => {
  const text = fs.readFileSync(path.join(src, name), "utf8");
  return { name, size: Buffer.byteLength(text), text };
});
fs.writeFileSync(path.join(out, "files.json"), JSON.stringify({ zip, apiBase: API_BASE, builtAt: Date.now(), files }));
console.log(`Packed ${files.length} extension files into frontend/dist/extension-pack/${zip} (sends to ${API_BASE})`);
