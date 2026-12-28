import { access } from "node:fs/promises";
import { chromium as playwright } from "playwright-core";
import { paintAtlasCell, paintTile } from "./paint.mjs";

const LOCAL_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  process.env.LOCALAPPDATA &&
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function resolveBrowser() {
  for (const candidate of LOCAL_CANDIDATES) {
    if (await exists(candidate)) return { executablePath: candidate, args: [] };
  }
  // Linux fallback used by the original project. It is not available on Windows.
  if (process.platform === "linux") {
    const { default: chromium } = await import("@sparticuz/chromium");
    return {
      executablePath: await chromium.executablePath(),
      args: chromium.args,
    };
  }
  throw new Error(
    "No Chrome/Edge browser found. Set CHROME_PATH to a Chromium-based browser executable.",
  );
}

// Canvas paths with transforms must run in a real browser: the native Node
// implementation distorts Kitty's ears, Nuke's sectors and Plasma's bolts.
// Chromium and the extracted game runtime are used only during the build.
export async function openRenderer(game, fontBytes) {
  const { executablePath, args } = await resolveBrowser();
  const browser = await playwright.launch({
    executablePath,
    args: [
      ...args,
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
    ],
    headless: true,
  });
  try {
    const context = await browser.newContext({ deviceScaleFactor: 2 });
    const page = await context.newPage();
    await page.evaluate(
      async ({ runtime, rendering, rarity, slot, font }) => {
        window.IS_PROD = true;
        CanvasRenderingContext2D.prototype[rendering.scaleMethod] = function (
          scale,
        ) {
          this.scale(scale, scale);
        };
        new Function(runtime)();
        Object.assign(globalThis.result, {
          rendering,
          superRarity: rarity,
          slot,
        });
        const face = new FontFace(
          rendering.font,
          `url(data:font/ttf;base64,${font})`,
        );
        await face.load();
        document.fonts.add(face);
      },
      {
        runtime: game.runtimeCode,
        rendering: game.rendering,
        rarity: { id: game.superRarity.id },
        slot: game.slot,
        font: fontBytes.toString("base64"),
      },
    );
    await page.addScriptTag({
      content: `globalThis.paintAtlasCell=${paintAtlasCell};globalThis.paintTile=${paintTile};
        globalThis.createCanvas=(width,height)=>{const c=document.createElement('canvas');c.width=width;c.height=height;return c;};`,
    });
    return {
      page,
      version: browser.version(),
      close: () => browser.close(),
      // Label-free tile (no quantity): the viewer draws the label pass on top.
      render: (id, rarity) =>
        page.evaluate(
          ({ id, rarity }) => {
            const game = globalThis.result;
            const petal = game.petals[id];
            const atlas = paintAtlasCell(game, petal, rarity, createCanvas);
            const { canvas, ...layout } = paintTile(
              game,
              atlas,
              petal,
              0,
              createCanvas,
            );
            return {
              ...layout,
              png: canvas.toDataURL("image/png").split(",")[1],
            };
          },
          { id, rarity },
        ),
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
