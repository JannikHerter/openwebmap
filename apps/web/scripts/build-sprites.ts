/**
 * Builds the map style's sprite (ADR 0015) into
 * public/map-sprites/<version>/{light,dark}{,@2x}.{png,json}: every POI icon on a circle of its
 * category's colour, the road number shields (stretchable), the one-way arrow and the town dots.
 * The version is the files' content hash (src/map/basemap/sprite-version.ts, generated), so a
 * changed sprite has a new address and the files can be cached for good. Run after changing
 * pois.ts, the shields or a colour:
 *
 *   pnpm --filter @openwebmap/web build-sprites
 *   pnpm --filter @openwebmap/web build-sprites --sheet out.png   # every POI kind with its icon
 *
 * Renders the SVGs with Playwright's Chromium (no image library needed). The icon sources are
 * in map-icons/ (CC0: Maki, Temaki, OpenStreetMap Carto; see map-icons/README.md).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "@playwright/test";
import { decodePng, encodePng } from "../../places/src/png.ts";
import {
  DARK,
  type Palette,
  POI_COLORS,
  type PoiCategory,
  SHIELD_LOOKS,
  type ShieldLook,
  WARM_LIGHT,
} from "../src/map/basemap/palette.ts";
import { DETAIL_ICONS, POI_KINDS, poiSprite, poiSprites } from "../src/map/basemap/pois.ts";
import { shieldSprites } from "../src/map/basemap/shields.ts";

const ICONS = new URL("../map-icons/", import.meta.url);
const OUT = new URL("../public/map-sprites/", import.meta.url);
const VERSION_FILE = new URL("../src/map/basemap/sprite-version.ts", import.meta.url);
/** The Android app draws offline maps with these too. */
const ANDROID = new URL("../../android/app/src/main/assets/offline/sprites/", import.meta.url);

/** One image of the sprite, at 1×; `svg` draws it at `ratio`. */
interface Item {
  id: string;
  width: number;
  height: number;
  svg: (ratio: number) => string;
  /** Stretchable images (shields), in 1× pixels. */
  stretch?: { x: [number, number]; y: [number, number]; content: [number, number, number, number] };
}

/** An icon's SVG as white shapes, with its own viewBox. */
function glyph(icon: string): { viewBox: string; body: string } {
  const [set, name] = icon.split(":") as [string, string];
  const text = readFileSync(new URL(`${set}/${name}.svg`, ICONS), "utf8");
  const root = /<svg\b([^>]*)>/s.exec(text);
  if (!root) throw new Error(`no <svg> in ${icon}`);
  const attrs = root[1] ?? "";
  const viewBox =
    /viewBox="([^"]+)"/.exec(attrs)?.[1] ??
    `0 0 ${/width="([\d.]+)/.exec(attrs)?.[1] ?? 15} ${/height="([\d.]+)/.exec(attrs)?.[1] ?? 15}`;
  const body = text
    .slice((root.index ?? 0) + root[0].length, text.lastIndexOf("</svg>"))
    .replace(/<title>.*?<\/title>/gs, "")
    .replace(/(fill|stroke)="(?!none)[^"]*"/g, '$1="#fff"')
    .replace(/(fill|stroke):\s*(?!none)[^;"]+/g, "$1:#fff");
  return { viewBox, body };
}

const POI_SIZE = 19;

function poiItem(id: string, icon: string, color: string, ring: string): Item {
  const { viewBox, body } = glyph(icon);
  return {
    id,
    width: POI_SIZE,
    height: POI_SIZE,
    svg: (r) => {
      const s = POI_SIZE * r;
      const g = 11 * r;
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">
<circle cx="${s / 2}" cy="${s / 2}" r="${s / 2 - 0.6 * r}" fill="${color}" stroke="${ring}" stroke-width="${1.2 * r}"/>
<svg x="${(s - g) / 2}" y="${(s - g) / 2}" width="${g}" height="${g}" viewBox="${viewBox}" fill="#fff">${body}</svg></svg>`;
    },
  };
}

/** A shield's shape, `d` px inside the image's edge (palette.ts SHIELD_LOOKS). */
function shieldShape(shape: string | undefined, w: number, h: number, d: number): string {
  const [r, b] = [w - d, h - d];
  const outline = {
    // the edges rise by 2 px to the middle, which the text's height leaves free at the sides
    hex: `M${d} ${d + 2}L${w / 2} ${d}L${r} ${d + 2}V${b - 2}L${w / 2} ${b}L${d} ${b - 2}Z`,
    cut: `M${d} ${d + 4}L${d + 4} ${d}H${r - 4}L${r} ${d + 4}V${b - 4}L${r - 4} ${b}H${d + 4}L${d} ${b - 4}Z`,
  }[shape ?? ""];
  if (outline) return `<path d="${outline}" stroke-linejoin="round"/>`;
  return `<rect x="${d}" y="${d}" width="${r - d}" height="${b - d}" rx="${4 - d}"/>`;
}

function shieldItem(id: string, look: ShieldLook): Item {
  const c = SHIELD_LOOKS[look];
  const shape = "shape" in c ? c.shape : undefined;
  const w = 24;
  const h = 18;
  return {
    id,
    width: w,
    height: h,
    // a slim box: the text fills the content box (MapLibre's line height, no padding
    // above and below), with 3 px beside it and 2 px above and below for the border
    stretch: { x: [5, 19], y: [5, 13], content: [3, 2, 21, 16] },
    svg: (r) => {
      // a thin dark rim around light borders, so white shields stand out on light roads
      const rim = c.border === c.text && c.text < "#8" ? "none" : "rgba(0,0,0,0.45)";
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${w * r}" height="${h * r}" viewBox="0 0 ${w} ${h}">
<g fill="${rim}">${shieldShape(shape, w, h, 0.5)}</g>
<g fill="${c.fill}" stroke="${c.border}" stroke-width="1">${shieldShape(shape, w, h, 1)}</g></svg>`;
    },
  };
}

function extras(p: Palette): Item[] {
  const dot = (id: string, rings: number): Item => ({
    id,
    width: 12,
    height: 12,
    svg: (r) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="${12 * r}" height="${12 * r}" viewBox="0 0 12 12">
<circle cx="6" cy="6" r="4.6" fill="${p.label.halo}"/><circle cx="6" cy="6" r="3.4" fill="${p.label.place}"/>
${rings > 1 ? `<circle cx="6" cy="6" r="1.4" fill="${p.label.halo}"/>` : ""}</svg>`,
  });
  return [
    dot("townspot", 1),
    dot("capital", 2),
    {
      // points along the line (MapLibre turns line icons with the line's direction)
      id: "oneway",
      width: 14,
      height: 8,
      svg: (r) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="${14 * r}" height="${8 * r}" viewBox="0 0 14 8">
<path d="M1 4h9M7.5 1.2 11 4l-3.5 2.8" fill="none" stroke="${p.label.oneway}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    },
  ];
}

function items(look: "light" | "dark"): Item[] {
  const palette = look === "dark" ? DARK : WARM_LIGHT;
  const colors = POI_COLORS[look];
  const ring = look === "dark" ? "#14161a" : "#ffffff";
  return [
    ...poiSprites().map((s) => poiItem(s.id, s.icon, colors[s.category], ring)),
    ...shieldSprites().map((s) => shieldItem(s.id, s.look)),
    ...extras(palette),
  ];
}

/** Shelf packing, in 1× pixels (1 px apart so neighbours don't bleed into each other). */
function pack(
  list: Item[],
  maxWidth = 512,
): { placed: { item: Item; x: number; y: number }[]; width: number; height: number } {
  const sorted = [...list].sort((a, b) => b.height - a.height || a.id.localeCompare(b.id));
  const placed: { item: Item; x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  let shelf = 0;
  for (const item of sorted) {
    if (x + item.width > maxWidth) {
      x = 0;
      y += shelf + 1;
      shelf = 0;
    }
    placed.push({ item, x, y });
    x += item.width + 1;
    shelf = Math.max(shelf, item.height);
  }
  return { placed, width: maxWidth, height: y + shelf };
}

async function render(
  page: Page,
  width: number,
  height: number,
  parts: { svg: string; x: number; y: number }[],
): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    async ({ width, height, parts }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
      for (const part of parts) {
        const img = new Image();
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(part.svg)}`;
        await img.decode();
        ctx.drawImage(img, part.x, part.y);
      }
      return canvas.toDataURL("image/png");
    },
    { width, height, parts },
  );
  const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  // Chromium filters each row against the one above and compresses fast. Compressing these
  // flat-colour icons' rows again, unfiltered, saves over 40% and keeps every pixel.
  // The sprites ship with both apps. Pay for maximum compression once at build time.
  return encodePng(decodePng(png), 9);
}

async function sheet(page: Page, out: string): Promise<void> {
  const colors = POI_COLORS.light;
  const rows: string[] = [];
  const entries = Object.entries(POI_KINDS).sort(([, a], [, b]) =>
    a.category.localeCompare(b.category),
  );
  for (const [kind, poi] of entries) {
    const cells = [[kind, poi.icon]] as [string, string | null][];
    for (const [detail, icon] of Object.entries(DETAIL_ICONS[kind] ?? {}))
      cells.push([`${kind}/${detail}`, icon]);
    for (const [label, icon] of cells) {
      const img = icon
        ? poiItem(
            poiSprite(poi.category, icon),
            icon,
            colors[poi.category as PoiCategory],
            "#fff",
          ).svg(2)
        : "";
      rows.push(
        `<div class="c"><div class="i">${img}</div><div><b style="color:${colors[poi.category]}">${label}</b><br><small>${icon ?? "(label only)"} · tier ${poi.tier}</small></div></div>`,
      );
    }
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.setContent(
    `<style>body{font:12px sans-serif;margin:8px;display:grid;grid-template-columns:repeat(6,1fr);gap:4px;background:#f3eee4}.c{display:flex;gap:6px;align-items:center}.i{width:38px;height:38px}</style>${rows.join("")}`,
  );
  await page.screenshot({ path: out, fullPage: true });
  console.log(`wrote ${out}`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const sheetAt = args.indexOf("--sheet");
  const browser = await chromium.launch();
  const page = await browser.newPage();
  if (sheetAt >= 0) {
    await sheet(page, args[sheetAt + 1] ?? "poi-sheet.png");
    await browser.close();
    process.exit(0);
  }
  const files = new Map<string, Buffer | string>();
  for (const look of ["light", "dark"] as const) {
    const { placed, width, height } = pack(items(look));
    for (const ratio of [1, 2]) {
      const suffix = ratio === 1 ? "" : `@${ratio}x`;
      const png = await render(
        page,
        width * ratio,
        height * ratio,
        placed.map((p) => ({ svg: p.item.svg(ratio), x: p.x * ratio, y: p.y * ratio })),
      );
      const json: Record<string, unknown> = {};
      for (const { item, x, y } of [...placed].sort((a, b) => a.item.id.localeCompare(b.item.id))) {
        const scaled = (v: number) => v * ratio;
        json[item.id] = {
          x: scaled(x),
          y: scaled(y),
          width: scaled(item.width),
          height: scaled(item.height),
          pixelRatio: ratio,
          ...(item.stretch
            ? {
                stretchX: [item.stretch.x.map(scaled)],
                stretchY: [item.stretch.y.map(scaled)],
                content: item.stretch.content.map(scaled),
              }
            : {}),
        };
      }
      files.set(`${look}${suffix}.png`, png);
      files.set(`${look}${suffix}.json`, `${JSON.stringify(json, null, 1)}\n`);
      console.log(
        `wrote ${look}${suffix} (${placed.length} images, ${Math.round(png.length / 1024)} kB)`,
      );
    }
  }
  await browser.close();
  const hash = createHash("sha256");
  for (const [name, content] of [...files].sort(([a], [b]) => a.localeCompare(b)))
    hash.update(name).update(content);
  const version = hash.digest("hex").slice(0, 10);
  // only the current version: the gateway serves the build's files as they are
  rmSync(OUT, { recursive: true, force: true });
  const dir = new URL(`${version}/`, OUT);
  mkdirSync(dir, { recursive: true });
  mkdirSync(ANDROID, { recursive: true });
  for (const [name, content] of files) {
    writeFileSync(new URL(name, dir), content);
    writeFileSync(new URL(name, ANDROID), content);
  }
  writeFileSync(
    VERSION_FILE,
    `// Generated by scripts/build-sprites.ts: the folder of the current sprite in
// public/map-sprites, the hash of its files.
export const SPRITE_VERSION = "${version}";
`,
  );
  console.log(`version ${version}`);
}
