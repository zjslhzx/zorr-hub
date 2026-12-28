// Copy a successful live build (dist/assembler) into apps/assembler/data/snapshot
// so offline builds can fall back to it with an explicit snapshot warning.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const projectRoot = path.resolve(root, "../..");
const distAssets = path.join(projectRoot, "dist", "assembler", "assets");
const snapshotDir = path.join(root, "data", "snapshot");

const hash = (data) => createHash("sha256").update(data).digest("hex");

async function main() {
  const assets = await readdir(distAssets);
  const recipesFile = assets.find((f) => /^recipes\..*\.json$/.test(f));
  const quantityFile = assets.find((f) => /^quantity\..*\.js$/.test(f));
  const fontFile = assets.find((f) => /^font\..*\.ttf$/.test(f));
  if (!recipesFile || !quantityFile || !fontFile)
    throw new Error("Build dist/assembler before capturing a snapshot");

  const data = JSON.parse(await readFile(path.join(distAssets, recipesFile), "utf8"));
  await rm(snapshotDir, { recursive: true, force: true });
  await mkdir(path.join(snapshotDir, "petals"), { recursive: true });

  for (const [slug, petal] of Object.entries(data.petals)) {
    const source = path.join(distAssets, path.basename(petal.image));
    const bytes = await readFile(source);
    const target = `petals/${slug}.png`;
    await writeFile(path.join(snapshotDir, target), bytes);
    petal.image = target;
  }
  const recipesJSON = JSON.stringify(data);
  await writeFile(path.join(snapshotDir, "recipes.json"), recipesJSON);
  const quantity = await readFile(path.join(distAssets, quantityFile), "utf8");
  await writeFile(path.join(snapshotDir, "quantity.js"), quantity);
  const font = await readFile(path.join(distAssets, fontFile));
  await writeFile(path.join(snapshotDir, "font.ttf"), font);

  const manifest = {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    sourceUrl: data.source.homepage,
    source: data.source,
    intervalMs: data.intervalMs,
    recipeCount: data.recipes.length,
    petalCount: Object.keys(data.petals).length,
    files: {
      recipes: "recipes.json",
      quantity: "quantity.js",
      font: "font.ttf",
    },
    sha256: {
      recipes: hash(recipesJSON),
      quantity: hash(quantity),
      font: hash(font),
    },
  };
  await writeFile(
    path.join(snapshotDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  console.log(
    `[snapshot] Captured ${manifest.recipeCount} recipes / ${manifest.petalCount} petals → data/snapshot/`,
  );
}

main().catch((error) => {
  console.error("[snapshot] FAILED:", error);
  process.exitCode = 1;
});
