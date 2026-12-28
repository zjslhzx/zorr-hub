import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";

const dist = fileURLToPath(new URL("../../../dist/assembler/", import.meta.url));

test("every shipped petal icon matches the rendering size and has visible pixels", async () => {
  const assets = await readdir(path.join(dist, "assets"));
  const dataFile = assets.find((f) => /^recipes\..*\.json$/.test(f));
  const data = JSON.parse(
    await readFile(path.join(dist, "assets", dataFile), "utf8"),
  );
  for (const [slug, petal] of Object.entries(data.petals)) {
    const imagePath = path.join(dist, "assets", path.basename(petal.image));
    const image = await loadImage(imagePath);
    assert.equal(image.width, data.rendering.pixelSize, slug);
    assert.equal(image.height, data.rendering.pixelSize, slug);
    const canvas = createCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
    let painted = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 0) painted++;
    assert.ok(painted > 0, `${slug} icon is not blank`);
  }
});

test("the shipped quantity label pass draws formatted quantities", async () => {
  const assets = await readdir(path.join(dist, "assets"));
  const quantityFile = assets.find((f) => /^quantity\..*\.js$/.test(f));
  const { drawQuantity } = await import(
    pathToFileURL(path.join(dist, "assets", quantityFile)).href
  );
  const calls = [];
  const ctx = {
    save() {},
    restore() {},
    translate(...args) {
      calls.push(["translate", ...args]);
    },
    scale() {},
    rotate() {},
    fillText(...args) {
      calls.push(["fillText", ...args]);
    },
    strokeText(...args) {
      calls.push(["strokeText", ...args]);
    },
  };
  const slot = { offsetLeft: 0, offsetTop: 0, offsetWidth: 100, qh: 2 };
  drawQuantity(ctx, slot);
  assert.equal(calls.find((c) => c[0] === "fillText")[1], "x2");
  calls.length = 0;
  drawQuantity(ctx, { ...slot, qh: 1999 });
  assert.equal(calls.find((c) => c[0] === "fillText")[1], "x1.99k");
});
