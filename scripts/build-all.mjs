import { spawnSync } from "node:child_process";
import { access, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const dist = path.join(root, "dist");
const snapshotOnly = process.argv.includes("--snapshot") || process.env.ASSEMBLER_SNAPSHOT === "1";

function run(label, script, args = [], env = {}) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(process.execPath, [path.join(root, script), ...args], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    console.error(`${label} failed with exit code ${result.status}`);
    process.exit(result.status || 1);
  }
}

await rm(dist, { recursive: true, force: true });
// Live extraction is attempted first; when upstream/native extraction is
// unavailable, the checked-in snapshot is used with an explicit warning.
run("Assembler", "apps/assembler/scripts/build.mjs",
  snapshotOnly ? ["--snapshot"] : [],
  snapshotOnly ? {} : { ALLOW_ASSEMBLER_SNAPSHOT: "1" });
run("Spawn", "apps/spawn/scripts/build.mjs");
run("Hub", "apps/hub/scripts/build.mjs");

const required = [
  "index.html",
  "assembler/index.html",
  "spawn/index.html",
];
for (const file of required) {
  try {
    await access(path.join(dist, file));
  } catch {
    console.error(`Build verification failed: dist/${file} is missing`);
    process.exit(1);
  }
}

const [assembler, spawn] = await Promise.all([
  readFile(path.join(dist, "assembler", "manifest.json"), "utf8").then(JSON.parse),
  readFile(path.join(dist, "spawn", "manifest.json"), "utf8").then(JSON.parse),
]);
console.log("\nBuild summary:");
console.log(
  `  assembler: mode=${assembler.mode} recipes=${assembler.recipeCount} petals=${assembler.petalCount} intervalMs=${assembler.intervalMs}`,
);
console.log(`  spawn: mobs=${spawn.mobs} petals=${spawn.petals}`);
console.log(`  hub: dist/index.html + dist/hub/assets/`);
console.log("\nAll sites built into dist/");
