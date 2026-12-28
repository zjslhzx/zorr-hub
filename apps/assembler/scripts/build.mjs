import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, rm, cp, rename, access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { download as httpDownload } from "./lib/http.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const projectRoot = path.resolve(root, "../..");
const sharedDir = path.join(projectRoot, "shared");
const cache = path.join(root, ".cache");
const staging = path.join(cache, "site");
const snapshotDir = path.join(root, "data", "snapshot");
const upstream = "https://zorr.pages.dev/";
const hash = (data) => createHash("sha256").update(data).digest("hex");
const assetName = (stem, ext, bytes) =>
  `${stem}.${hash(bytes).slice(0, 12)}.${ext}`;
const log = (message) => console.log(`[build] ${message}`);

function parseArgs(argv) {
  const args = { out: path.join(projectRoot, "dist", "assembler"), snapshot: false, allowSnapshot: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") args.out = path.resolve(argv[++i]);
    else if (arg === "--snapshot") args.snapshot = true;
    else if (arg === "--allow-snapshot") args.allowSnapshot = true;
  }
  if (process.env.ALLOW_ASSEMBLER_SNAPSHOT === "1") args.allowSnapshot = true;
  return args;
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function download(url) {
  const result = await httpDownload(url);
  return { body: result.text(), type: result.type, url: result.url };
}

async function buildLive() {
  // Native/heavy extraction dependencies load lazily so snapshot builds work
  // on Node versions without an isolated-vm prebuild (e.g. Node 26).
  const { Path2D } = await import("@napi-rs/canvas");
  const { webcrack } = await import("webcrack");
  const { default: deobfuscator } = await import("zorr-deobfuscator");
  const { extract } = await import("./lib/extract.mjs");
  const { openRenderer } = await import("./lib/browser.mjs");
  await mkdir(cache, { recursive: true });
  log(`Fetching ${upstream}`);
  const page = await download(upstream);
  const scripts = [
    ...page.body.matchAll(
      /<script\b[^>]*?\ssrc\s*=\s*["']([^"']+\.js(?:\?[^"']*)?)["']/gi,
    ),
  ];
  if (scripts.length !== 1)
    throw new Error(
      `Expected one upstream game script, found ${scripts.length}`,
    );
  const sourceUrl = new URL(scripts[0][1], page.url).href;
  if (new URL(sourceUrl).origin !== new URL(upstream).origin)
    throw new Error("Unexpected upstream script origin");
  const script = await download(sourceUrl);
  if (/html/i.test(script.type) || /^\s*</.test(script.body))
    throw new Error("Upstream game script returned HTML");
  const sourceHash = hash(script.body);
  const fetchedAt = new Date().toISOString();
  log(`Fetched ${sourceUrl} (${sourceHash.slice(0, 12)})`);
  // Cache only the expensive decode, keyed by bytes fetched on EVERY build and engine version.
  const engine = JSON.parse(
    await readFile(path.join(root, "..", "..", "package.json"), "utf8"),
  ).dependencies["zorr-deobfuscator"];
  const decodedFile = path.join(
    cache,
    `${sourceHash}.${hash(engine).slice(0, 12)}.decoded.js`,
  );
  let decoded;
  try {
    decoded = await readFile(decodedFile, "utf8");
    log("Reusing matching decoded source");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    log("Running webcrack and zorr-deobfuscator");
    const cracked = await webcrack(script.body);
    decoded = deobfuscator.deobfuscate(cracked.code, {
      log: (...messages) => {
        const message = messages.join(" ");
        if (/^Phase|^  [\d]|^Size:/.test(message)) log(message.trim());
      },
    }).code;
    await writeFile(decodedFile, decoded);
  }
  const game = extract(decoded, { Path2D });
  const petals = new Map();
  const items = (list) =>
    list.map(({ petal, count }) => {
      petals.set(petal.slug, petal);
      return { slug: petal.slug, count };
    });
  const recipes = game.recipes.map((r) => ({
    id: r.id,
    inputs: items(r.inputs),
    outputs: items(r.outputs),
  }));
  const images = {};
  if (!/^[\w -]+$/.test(game.rendering.font))
    throw new Error(`Unsafe font family ${game.rendering.font}`);
  const fontStyleURL = new URL("https://fonts.googleapis.com/css2");
  fontStyleURL.searchParams.set("family", game.rendering.font);
  // One subset serves both the icon renderer and the page text (printable ASCII + "–…").
  const ascii = String.fromCharCode(
    ...Array.from({ length: 95 }, (_, i) => i + 32),
  );
  const characters = [
    ...new Set([...petals.values()].map((p) => p.name).join("") + ascii + "–…"),
  ].join("");
  fontStyleURL.searchParams.set("text", characters);
  const fontStyle = await download(fontStyleURL.href);
  const fontURL = fontStyle.body.match(/src:\s*url\(([^)]+)\)/)?.[1];
  if (!fontURL) throw new Error("Upstream icon font URL was not found");
  const fontResponse = await httpDownload(fontURL);
  const fontBytes = Buffer.from(fontResponse.body);
  const fontHash = hash(fontBytes);
  await writeFile(path.join(cache, `font.${fontHash}.ttf`), fontBytes);
  log(`Loaded upstream icon font: ${game.rendering.font}`);
  let tileRendering;
  const renderer = await openRenderer(game, fontBytes);
  log(`Rendering with Chromium ${renderer.version}`);
  const petalFiles = new Map();
  // This is the original icon renderer. Supply the lowest body count while retaining
  // the original size/position/angle; Super is a presentation color, not a quantity.
  try {
    for (const [slug, petal] of petals) {
      if (!/^[a-z\d_]+$/.test(slug))
        throw new Error(`Unsafe petal slug ${slug}`);
      const counts = game.rarities.map((r) =>
        game.property(petal, "count", r.id),
      );
      if (!counts.every((c) => Number.isSafeInteger(c) && c >= 0))
        throw new Error(`Invalid body count ${slug}`);
      const minimum = Math.min(...counts);
      const rarity = game.rarities[counts.indexOf(minimum)];
      const { png, ...layout } = await renderer.render(petal.id, rarity.id);
      tileRendering = layout;
      const bytes = Buffer.from(png, "base64");
      petalFiles.set(slug, bytes);
      images[slug] = { name: petal.name, bodies: minimum };
    }
  } finally {
    await renderer.close();
  }
  const data = {
    schemaVersion: 3,
    source: {
      homepage: upstream,
      script: sourceUrl,
      sha256: sourceHash,
      fetchedAt,
      extraction: game.extraction,
      mode: "live",
    },
    intervalMs: game.intervalMs,
    slot: game.slot,
    rendering: {
      ...game.rendering,
      ...tileRendering,
      engine: `Chromium ${renderer.version}`,
      fontURL,
      fontStyleURL: fontStyleURL.href,
      fontSha256: fontHash,
    },
    rarity: {
      name: game.superRarity.name,
      slug: game.superRarity.slug,
      color: game.superRarity.color,
    },
    recipes,
    petals: images,
  };
  return {
    data,
    petalFiles,
    quantityCode: game.quantityCode,
    quantityLine: game.extraction.quantityLine,
    fontBytes,
    mode: "live",
  };
}

async function buildSnapshot() {
  const manifestFile = path.join(snapshotDir, "manifest.json");
  if (!(await exists(manifestFile)))
    throw new Error(`Snapshot not found: ${manifestFile}`);
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  const data = JSON.parse(
    await readFile(path.join(snapshotDir, manifest.files.recipes), "utf8"),
  );
  const quantityCode = await readFile(
    path.join(snapshotDir, manifest.files.quantity),
    "utf8",
  );
  const fontBytes = await readFile(
    path.join(snapshotDir, manifest.files.font),
  );
  const petalFiles = new Map();
  for (const [slug, petal] of Object.entries(data.petals)) {
    const file = path.join(
      snapshotDir,
      "petals",
      path.basename(petal.image),
    );
    petalFiles.set(slug, await readFile(file));
    petal.image = `petals/${path.basename(petal.image)}`;
  }
  data.source = {
    ...data.source,
    mode: "snapshot",
    snapshotCapturedAt: manifest.capturedAt,
    snapshotSource: manifest.sourceUrl || data.source.homepage,
  };
  log(
    `Using snapshot captured ${manifest.capturedAt} (${Object.keys(data.petals).length} petals, ${data.recipes.length} recipes)`,
  );
  return {
    data,
    petalFiles,
    quantityCode,
    quantityLine: manifest.quantityLine || "snapshot",
    fontBytes,
    mode: "snapshot",
  };
}

const IMAGE_TARGET = 256;

async function downscalePetal(bytes) {
  const { loadImage, createCanvas } = await import("@napi-rs/canvas");
  const image = await loadImage(bytes);
  if (image.width <= IMAGE_TARGET && image.height <= IMAGE_TARGET) return bytes;
  const canvas = createCanvas(IMAGE_TARGET, IMAGE_TARGET);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, IMAGE_TARGET, IMAGE_TARGET);
  return canvas.toBuffer("image/png");
}

async function minifyJs(source) {
  try {
    const { transform } = await import("esbuild");
    return (await transform(source, {
      loader: "js", minify: true, legalComments: "none", charset: "utf8",
    })).code;
  } catch {
    return source;
  }
}

async function writeSite(bundle, args) {
  const { data, petalFiles, quantityCode, quantityLine, fontBytes, mode } = bundle;
  await rm(staging, { recursive: true, force: true });
  await mkdir(path.join(staging, "assets"), { recursive: true });
  if (data.rendering.pixelSize > IMAGE_TARGET) {
    data.rendering = { ...data.rendering, pixelSize: IMAGE_TARGET };
  }
  const images = {};
  for (const [slug, petal] of Object.entries(data.petals)) {
    const original = petalFiles.get(slug);
    if (!original) throw new Error(`Missing rendered petal ${slug}`);
    const bytes = await downscalePetal(original);
    const file = assetName(`petal-${slug}`, "png", bytes);
    await writeFile(path.join(staging, "assets", file), bytes);
    images[slug] = { ...petal, image: `./${file}` };
  }
  data.petals = images;
  const dataJSON = JSON.stringify(data);
  const dataFile = assetName("recipes", "json", dataJSON);
  await writeFile(path.join(staging, "assets", dataFile), dataJSON);

  const schedule = await minifyJs(await readFile(path.join(root, "src/schedule.mjs"), "utf8"));
  const scheduleFile = assetName("schedule", "js", schedule);
  await writeFile(path.join(staging, "assets", scheduleFile), schedule);

  const recipesSource = await minifyJs(await readFile(path.join(root, "src/recipes.mjs"), "utf8"));
  const recipesFile = assetName("recipes", "js", recipesSource);
  await writeFile(path.join(staging, "assets", recipesFile), recipesSource);

  const i18nSource = await minifyJs(await readFile(path.join(sharedDir, "i18n.mjs"), "utf8"));
  const i18nFile = assetName("i18n", "js", i18nSource);
  await writeFile(path.join(staging, "assets", i18nFile), i18nSource);

  const formatSource = await minifyJs(await readFile(path.join(sharedDir, "format.mjs"), "utf8"));
  const formatFile = assetName("format", "js", formatSource);
  await writeFile(path.join(staging, "assets", formatFile), formatSource);

  const domSource = await minifyJs(await readFile(path.join(sharedDir, "dom.mjs"), "utf8"));
  const domFile = assetName("dom", "js", domSource);
  await writeFile(path.join(staging, "assets", domFile), domSource);

  const quantityExport = /export\s*\{[^}]*\bdrawQuantity\b/.test(quantityCode)
    ? ""
    : "\nexport { drawQuantity };";
  const quantity = `// Upstream slot renderer label pass (source line ${quantityLine}).\n${quantityCode}${quantityExport}\n`;
  const quantityFile = assetName("quantity", "js", quantity);
  await writeFile(path.join(staging, "assets", quantityFile), quantity);

  const app = (await readFile(path.join(root, "src/app.js"), "utf8"))
    .replace('"./schedule.mjs"', `"./${scheduleFile}"`)
    .replace('"./recipes.mjs"', `"./${recipesFile}"`)
    .replace('"./i18n.mjs"', `"./${i18nFile}"`)
    .replace('"./format.mjs"', `"./${formatFile}"`)
    .replace('"../../shared/dom.mjs"', `"./${domFile}"`)
    .replace('"./quantity.mjs"', `"./${quantityFile}"`)
    .replace("__DATA_URL__", `./${dataFile}`);
  const appFile = assetName("app", "js", app);
  await writeFile(path.join(staging, "assets", appFile), app);

  const fontFile = assetName("font", "ttf", fontBytes);
  await writeFile(path.join(staging, "assets", fontFile), fontBytes);
  const themeCss = await readFile(path.join(sharedDir, "theme.css"), "utf8");
  const css =
    `@font-face{font-family:"${data.rendering.font}";src:url(./${fontFile}) format("truetype");font-display:swap}\n` +
    `:root{--font:"${data.rendering.font}";--super:${data.rarity.color};--petal-image-size:${(1 + (2 * data.rendering.padding) / data.rendering.tileSize) * 100}%;--petal-image-offset:${(-data.rendering.padding / data.rendering.tileSize) * 100}%}\n` +
    themeCss +
    "\n" +
    (await readFile(path.join(root, "src/style.css"), "utf8"));
  const cssFile = assetName("style", "css", css);
  await writeFile(path.join(staging, "assets", cssFile), css);

  const html = (await readFile(path.join(root, "src/index.html"), "utf8"))
    .replace("__STYLE_URL__", `./assets/${cssFile}`)
    .replace("__APP_URL__", `./assets/${appFile}`);
  await writeFile(path.join(staging, "index.html"), html);
  const manifest = {
    mode,
    data: `./assets/${dataFile}`,
    quantity: `./assets/${quantityFile}`,
    font: `./assets/${fontFile}`,
    builtAt: new Date().toISOString(),
    intervalMs: data.intervalMs,
    recipeCount: data.recipes.length,
    petalCount: Object.keys(data.petals).length,
    source: data.source,
  };
  await writeFile(
    path.join(staging, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  await cp(path.join(root, "public"), staging, { recursive: true });

  // Replace only the assembler output directory, leaving dist/ siblings intact.
  await rm(args.out, { recursive: true, force: true });
  await mkdir(path.dirname(args.out), { recursive: true });
  await rename(staging, args.out);
  log(
    `${data.recipes.length} recipes, ${Object.keys(data.petals).length} icons, interval ${data.intervalMs}ms, mode ${mode}`,
  );
  log(`Static site ready in ${args.out}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let bundle;
  if (args.snapshot) {
    bundle = await buildSnapshot();
  } else {
    try {
      bundle = await buildLive();
    } catch (error) {
      const canFallback =
        (args.allowSnapshot || process.env.ALLOW_ASSEMBLER_SNAPSHOT === "1") &&
        (await exists(path.join(snapshotDir, "manifest.json")));
      if (!canFallback) throw error;
      console.warn(
        `[build] Live extraction failed (${error.message}). Falling back to snapshot data.`,
      );
      bundle = await buildSnapshot();
    }
  }
  await writeSite(bundle, args);
}

main().catch((error) => {
  console.error("[build] FAILED:", error);
  process.exitCode = 1;
});
