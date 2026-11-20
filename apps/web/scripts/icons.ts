/**
 * Renders the PNG app icons from public/icon.svg (the single source of the icon).
 * Run after changing the SVG:
 *
 *   node scripts/icons.ts
 *
 * - icon-192.png / icon-512.png: rounded tile with transparent corners (manifest, "any")
 * - icon-maskable-512.png: full-bleed tile, artwork shrunk into the maskable safe zone
 * - apple-touch-icon.png: full-bleed 180 px tile (iOS rounds the corners itself)
 */
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const publicDir = new URL("../public/", import.meta.url);
const svg = readFileSync(new URL("icon.svg", publicDir), "utf8");
if (!svg.includes(' rx="14"') || !svg.includes('<g id="art">'))
  throw new Error('icon.svg needs a tile <rect ... rx="14"> and the artwork in <g id="art">');

const fullBleed = svg.replace(' rx="14"', "");
// Maskable safe zone: a circle of 80 % of the icon's size. Shrinking the artwork to 88 %
// keeps its corners inside it.
const maskable = fullBleed.replace(
  '<g id="art">',
  '<g id="art" transform="translate(32 32) scale(0.88) translate(-32 -32)">',
);

const outputs: [file: string, source: string, size: number][] = [
  ["icon-192.png", svg, 192],
  ["icon-512.png", svg, 512],
  ["icon-maskable-512.png", maskable, 512],
  ["apple-touch-icon.png", fullBleed, 180],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, source, size] of outputs) {
  await page.setViewportSize({ width: size, height: size });
  const src = `data:image/svg+xml;base64,${Buffer.from(source).toString("base64")}`;
  await page.setContent(
    `<body style="margin:0"><img src="${src}" width="${size}" height="${size}" style="display:block"></body>`,
  );
  await page.locator("img").evaluate((img: HTMLImageElement) => img.decode());
  await page.screenshot({ path: new URL(file, publicDir).pathname, omitBackground: true });
  console.log(`wrote public/${file}`);
}
await browser.close();
