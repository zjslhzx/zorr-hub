// Fetch the already-built assembler data from the live site without running the
// deobfuscation pipeline. Produces the same snapshot layout as capture-snapshot.
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { download } from "./lib/http.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const snapshotDir = path.join(root, "data", "snapshot");
const base = process.env.ASSEMBLER_SNAPSHOT_URL || "https://zorr.imouto.life/assembler/";
const hash = (data) => createHash("sha256").update(data).digest("hex");

async function fetchText(url) {
  return (await download(url)).text();
}

async function fetchBytes(url) {
  return (await download(url)).body;
}

async function main() {
  const pageUrl = new URL(base);
  const html = await fetchText(pageUrl.href);
  const assetUrl = (name) => new URL(`assets/${name}`, pageUrl).href;

  const styleHref = html.match(/href="\.\/(assets\/style\.[^"]+\.css)"/)?.[1];
  const appHref = html.match(/src="\.\/(assets\/app\.[^"]+\.js)"/)?.[1];
  if (!styleHref || !appHref)
    throw new Error("Could not locate built assembler assets on the live page");
  const css = await fetchText(new URL(styleHref, pageUrl).href);
  const app = await fetchText(new URL(appHref, pageUrl).href);
  const fontName = css.match(/url\(\.\/(font\.[^)]+\.ttf)\)/)?.[1];
  const quantityName = app.match(/(quantity\.[a-f0-9]+\.js)/)?.[1];
  const recipesName = app.match(/(recipes\.[a-f0-9]+\.json)/)?.[1];
  if (!fontName || !quantityName || !recipesName)
    throw new Error("Could not locate font/quantity/recipes assets on the live page");

  const data = JSON.parse(await fetchText(assetUrl(recipesName)));
  const quantity = await fetchText(assetUrl(quantityName));
  const font = await fetchBytes(assetUrl(fontName));

  await rm(snapshotDir, { recursive: true, force: true });
  await mkdir(path.join(snapshotDir, "petals"), { recursive: true });
  const entries = Object.entries(data.petals);
  let cursor = 0;
  async function worker() {
    while (cursor < entries.length) {
      const [slug, petal] = entries[cursor++];
      const fileName = path.basename(petal.image);
      const bytes = await fetchBytes(assetUrl(fileName));
      const target = `petals/${slug}.png`;
      await writeFile(path.join(snapshotDir, target), bytes);
      petal.image = target;
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  console.log(`[snapshot] Downloaded ${entries.length} petal icons`);
  const recipesJSON = JSON.stringify(data);
  await writeFile(path.join(snapshotDir, "recipes.json"), recipesJSON);
  await writeFile(path.join(snapshotDir, "quantity.js"), quantity);
  await writeFile(path.join(snapshotDir, "font.ttf"), font);
  const manifest = {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    sourceUrl: pageUrl.href,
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
    `[snapshot] Fetched live snapshot: ${manifest.recipeCount} recipes / ${manifest.petalCount} petals`,
  );
}

main().catch((error) => {
  console.error("[snapshot] FAILED:", error);
  process.exitCode = 1;
});
