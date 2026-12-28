import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, rm, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const projectRoot = path.resolve(root, "../..");
const dist = path.join(projectRoot, "dist");
const outDir = path.join(dist, "hub");
const assets = path.join(outDir, "assets");
const shared = path.join(projectRoot, "shared");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 12);

await rm(outDir, { recursive: true, force: true });
await mkdir(assets, { recursive: true });
const put = async (name, ext, bytes) => {
  const rel = `hub/assets/${name}.${hash(bytes)}.${ext}`;
  await writeFile(path.join(dist, rel), bytes);
  return `./${rel}`;
};

const bundled = await build({
  entryPoints: [path.join(root, "src/app.js")],
  bundle: true,
  write: false,
  minify: true,
  format: "esm",
  target: ["es2022"],
});
const app = await put("app", "js", bundled.outputFiles[0].contents);
const fontBytes = await readFile(path.join(projectRoot, "apps/spawn/public/assets/fredoka-one.ttf"));
const fontFile = `font.${hash(fontBytes)}.ttf`;
await writeFile(path.join(assets, fontFile), fontBytes);
const cssText =
  `@font-face{font-family:"Fredoka One";src:url(./${fontFile}) format("truetype");font-display:swap}\n` +
  (await readFile(path.join(shared, "theme.css"), "utf8")) +
  "\n" +
  (await readFile(path.join(root, "src/style.css"), "utf8"));
const css = await put("style", "css", cssText);
const html = (await readFile(path.join(root, "src/index.html"), "utf8"))
  .replace("__STYLE_URL__", css)
  .replace("__APP_URL__", app);
await writeFile(path.join(dist, "index.html"), html);
try {
  await copyFile(path.join(dist, "assembler", "404.html"), path.join(dist, "404.html"));
} catch {}
await copyFile(path.join(root, "public/_headers"), path.join(dist, "_headers"));
console.log(`Built Zorr Hub home → ${path.join(dist, "index.html")}`);
