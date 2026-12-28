// Lightweight repository lint: syntax checks every tracked JS/MJS module and
// rejects accidental merge artifacts or duplicate i18n keys.
import { readdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const skipDirs = new Set([
  "node_modules", ".git", ".venv", "dist", "data", "public", ".cache", "调研附件", "var",
]);
const files = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") && entry.name !== ".github") continue;
    if (skipDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full);
    else if (/\.(js|mjs)$/.test(entry.name)) files.push(full);
  }
}
for (const dir of ["apps", "shared", "scripts", "worker", "tests"]) {
  await walk(path.join(root, dir));
}

let failed = false;
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) {
    failed = true;
    console.error(`\nSyntax error in ${path.relative(root, file)}:\n${result.stderr}`);
  }
}

const i18n = await readFile(path.join(root, "shared", "i18n.mjs"), "utf8");
for (const match of i18n.matchAll(/const (en|zh) = \{([\s\S]*?)\n\};/g)) {
  const seen = new Set();
  for (const keyMatch of match[2].matchAll(/^\s*"([^"]+)":/gm)) {
    const key = keyMatch[1];
    if (seen.has(key)) {
      failed = true;
      console.error(`Duplicate i18n key in ${match[1]}: ${key}`);
    }
    seen.add(key);
  }
}

if (failed) process.exit(1);
console.log(`Lint OK: ${files.length} JS files, i18n keys unique.`);
