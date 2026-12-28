import { test } from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadImage } from "@napi-rs/canvas";
import { scheduleAt } from "../src/schedule.mjs";

const dist = fileURLToPath(new URL("../../../dist/assembler/", import.meta.url));

test("built site contains complete recipes, manifest and a valid icon for every item", async () => {
  const manifest = JSON.parse(
    await readFile(path.join(dist, "manifest.json"), "utf8"),
  );
  assert.ok(["snapshot", "live"].includes(manifest.mode));
  assert.equal(manifest.intervalMs, 3_600_000);
  assert.equal(manifest.recipeCount, 55);
  assert.equal(manifest.petalCount, 104);
  assert.ok(Number.isFinite(Date.parse(manifest.builtAt)));
  assert.match(manifest.data, /^\.\/assets\/recipes\..*\.json$/);
  assert.match(manifest.quantity, /^\.\/assets\/quantity\..*\.js$/);
  assert.match(manifest.font, /^\.\/assets\/font\..*\.ttf$/);

  const data = JSON.parse(
    await readFile(path.join(dist, manifest.data), "utf8"),
  );
  assert.equal(data.schemaVersion, 3);
  assert.equal(data.rarity.slug, "super");
  assert.match(data.rarity.color, /^#[a-f\d]{6}$/i);
  assert.match(data.source.script, /^https:\/\/zorr\.pages\.dev\/[^/]+\.js/);
  assert.match(data.source.sha256, /^[a-f\d]{64}$/);
  assert.ok(Number.isFinite(Date.parse(data.source.fetchedAt)));
  if (manifest.mode === "snapshot") {
    assert.equal(data.source.mode, "snapshot");
    assert.ok(Number.isFinite(Date.parse(data.source.snapshotCapturedAt)));
    assert.match(data.source.snapshotSource, /^https?:\/\//);
  }
  assert.equal(data.recipes.length, manifest.recipeCount);
  assert.equal(Object.keys(data.petals).length, manifest.petalCount);
  for (const [id, recipe] of data.recipes.entries()) {
    assert.equal(recipe.id, id);
    assert.ok(recipe.inputs.length && recipe.outputs.length);
    for (const item of [...recipe.inputs, ...recipe.outputs]) {
      assert.ok(Number.isSafeInteger(item.count) && item.count > 0);
      assert.ok(data.petals[item.slug]?.name);
    }
  }
  for (const petal of Object.values(data.petals)) {
    assert.ok(Number.isSafeInteger(petal.bodies) && petal.bodies >= 0);
    const iconPath = path.join(dist, "assets", path.basename(petal.image));
    assert.ok((await stat(iconPath)).size > 0);
    const image = await loadImage(iconPath);
    assert.equal(image.width, data.rendering.pixelSize);
    assert.equal(image.height, data.rendering.pixelSize);
  }
  const s = scheduleAt(Date.now(), data.recipes, data.intervalMs);
  assert.equal(
    new Set(
      [s.previous, s.current, s.next, ...s.upcoming].map((e) => e.recipe.id),
    ).size,
    data.recipes.length,
  );
});

test("published output has no placeholders, external scripts or game runtime", async () => {
  const html = await readFile(path.join(dist, "index.html"), "utf8");
  assert.doesNotMatch(html, /__[A-Z_]+__|<script[^>]*src=["']https?:/);
  assert.match(html, /href="\.\/assets\/style\..*\.css"/);
  assert.match(html, /src="\.\/assets\/app\..*\.js"/);
  const assets = await readdir(path.join(dist, "assets"));
  const app = await readFile(
    path.join(
      dist,
      "assets",
      assets.find((f) => /^app\..*\.js$/.test(f)),
    ),
    "utf8",
  );
  assert.doesNotMatch(
    app,
    /__[A-Z_]+__|research\/|deobfuscator|WebSocket/,
  );
  for (const module of ["schedule", "recipes", "i18n", "format", "quantity"]) {
    const file = assets.find((f) => new RegExp(`^${module}\\..*\\.js$`).test(f));
    assert.ok(file, `${module} module is emitted`);
    assert.ok(app.includes(`from "./${file}"`), `app imports ${module}`);
  }
  const quantityFile = assets.find((f) => /^quantity\..*\.js$/.test(f));
  const quantity = await readFile(
    path.join(dist, "assets", quantityFile),
    "utf8",
  );
  assert.match(quantity, /export \{ drawQuantity \};/);
  assert.ok(quantity.length < 4096, "label pass only, not the game runtime");
  assert.doesNotMatch(quantity, /petals|recipes|WebSocket|drawImage/);

  const manifest = JSON.parse(
    await readFile(path.join(dist, "manifest.json"), "utf8"),
  );
  const data = JSON.parse(
    await readFile(path.join(dist, manifest.data), "utf8"),
  );
  const css = await readFile(
    path.join(
      dist,
      "assets",
      assets.find((f) => /^style\..*\.css$/.test(f)),
    ),
    "utf8",
  );
  const font = css.match(
    /@font-face\{font-family:"([^"]+)";src:url\(\.\/([^)]+)\)/,
  );
  assert.equal(font[1], data.rendering.font);
  assert.equal(
    createHash("sha256")
      .update(await readFile(path.join(dist, "assets", font[2])))
      .digest("hex"),
    data.rendering.fontSha256,
  );
  assert.match(css, /font:\s*[\d.]+px\/[\d.]+ var\(--font\)/);
  assert.doesNotMatch(html, /<section id="hero"[^>]*aria-live/);
  assert.ok(data.rendering.pixelSize <= 256, "petal bitmaps are downscaled at build time");
  assert.ok(assets.some((name) => /^dom\..*\.js$/.test(name)), "shared DOM helpers are emitted");
  assert.deepEqual((await readdir(dist)).sort(), [
    "404.html",
    "_headers",
    "assets",
    "index.html",
    "manifest.json",
  ]);
});
