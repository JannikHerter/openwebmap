/**
 * Screenshots of the map at fixed places, for judging changes to the map style (ADR 0015):
 * every view in light and dark, on desktop and mobile. Compare two runs side by side.
 *
 *   node scripts/reference-views.ts <label> [base-url] [--only=name,name]
 *
 * Writes data/style-reference/<label>/<view>-<light|dark>-<desktop|mobile>.png (git-ignored,
 * outside the temp folders, so a reboot keeps them). Needs the running app (default: this
 * checkout's dev server, see dev-server.ts; it needs the gateway).
 */
import { mkdirSync } from "node:fs";
import { chromium, type Page } from "@playwright/test";
import { assertOwnDevServer, devUrl } from "../dev-server.ts";
import type { MapLayers } from "../src/map/layers.ts";
import { fullMapStorage } from "./full-map.ts";

export interface ReferenceView {
  name: string;
  zoom: number;
  lat: number;
  lon: number;
  /** What to look at. */
  note: string;
  /** Map layers switched on for the view (the layer picker's stored choice). */
  layers?: Partial<MapLayers>;
}

const TRANSIT = { transit: true } satisfies Partial<MapLayers>;

export const VIEWS: ReferenceView[] = [
  { name: "geisingen-z14", zoom: 14, lat: 48.2345, lon: 9.4015, note: "village, L 253 / B 312" },
  { name: "geisingen-z16", zoom: 16, lat: 48.2345, lon: 9.4015, note: "fire station, POIs" },
  { name: "geisingen-z17", zoom: 17, lat: 48.2346, lon: 9.4027, note: "fire station, hairdresser" },
  { name: "geisingen-z18", zoom: 18, lat: 48.2338, lon: 9.4022, note: "house numbers" },
  { name: "tuebingen-z15", zoom: 15, lat: 48.5216, lon: 9.0576, note: "town centre, POI density" },
  { name: "tuebingen-z17", zoom: 17, lat: 48.5205, lon: 9.0555, note: "old town, shops, paths" },
  {
    name: "stuttgart-z11",
    zoom: 11,
    lat: 48.775,
    lon: 9.1,
    note: "A 8 / A 81 / B 10 / B 14, traffic",
  },
  { name: "leonberg-z14", zoom: 14, lat: 48.7935, lon: 9.0225, note: "motorway junction, links" },
  {
    name: "traffic-z13",
    zoom: 13,
    lat: 52.073,
    lon: 5.085,
    note: "motorway traffic (A2 / A12, NDW measures every lane): live, so it differs per run",
  },
  { name: "utrecht-z12", zoom: 12, lat: 52.09, lon: 5.12, note: "NL A / N / E shields" },
  { name: "amsterdam-z14", zoom: 14, lat: 52.37, lon: 4.89, note: "S roads, dense city" },
  { name: "brussels-z12", zoom: 12, lat: 50.85, lon: 4.36, note: "BE ring R0, E / A / N" },
  { name: "luxembourg-z12", zoom: 12, lat: 49.61, lon: 6.13, note: "LU A / B / N / CR" },
  { name: "region-z7", zoom: 7, lat: 51.2, lon: 7.5, note: "overview, motorway shields" },
  { name: "region-z9", zoom: 9, lat: 48.6, lon: 9.2, note: "towns, national roads" },
  {
    name: "transit-region-z7",
    zoom: 7,
    lat: 51.2,
    lon: 7.5,
    note: "public transport: long-distance and regional trains",
    layers: TRANSIT,
  },
  {
    name: "transit-koeln-z12",
    zoom: 12,
    lat: 50.94,
    lon: 6.95,
    note: "public transport: S-Bahn, Stadtbahn bundles, stations",
    layers: TRANSIT,
  },
  {
    name: "transit-koeln-z15",
    zoom: 15,
    lat: 50.9365,
    lon: 6.9455,
    note: "public transport: Neumarkt, tram bundle, badges, buses",
    layers: TRANSIT,
  },
  {
    name: "transit-berlin-z13",
    zoom: 13,
    lat: 52.515,
    lon: 13.4,
    note: "public transport: U-Bahn colours, S-Bahn trunk, trams",
    layers: TRANSIT,
  },
  {
    name: "transit-amsterdam-z14",
    zoom: 14,
    lat: 52.37,
    lon: 4.895,
    note: "public transport: trams, metro, ferries",
    layers: TRANSIT,
  },
];

const VARIANTS = [
  { scheme: "light", device: "desktop" },
  { scheme: "dark", device: "desktop" },
  { scheme: "light", device: "mobile" },
  { scheme: "dark", device: "mobile" },
] as const;

async function shoot(
  page: Page,
  url: string,
  path: string,
  layers: Partial<MapLayers> = {},
): Promise<void> {
  await page.goto(url, { waitUntil: "load" });
  const want = JSON.stringify(layers);
  const have = await page.evaluate(() => localStorage.getItem("owm:map-layers") ?? "{}");
  if (have !== want) {
    await page.evaluate((value) => localStorage.setItem("owm:map-layers", value), want);
    // not a reload: the address has the previous view's layers by now, and they'd win
    await page.goto("about:blank");
    await page.goto(url, { waitUntil: "load" });
  }
  // the map is idle once every tile, glyph and icon is in
  await page
    .waitForFunction(
      () => {
        const map = (window as { __owmMap?: { loaded(): boolean; areTilesLoaded(): boolean } })
          .__owmMap;
        return map?.loaded() && map.areTilesLoaded();
      },
      undefined,
      { timeout: 20_000 },
    )
    .catch(() => {
      // production builds have no __owmMap: fall back to waiting
    });
  await page.waitForTimeout(2500);
  await page.screenshot({ path });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const positional = args.filter((a) => !a.startsWith("--"));
  const label = positional[0];
  if (!label) {
    console.error("usage: node scripts/reference-views.ts <label> [base-url] [--only=a,b]");
    process.exit(1);
  }
  const base = (positional[1] ?? devUrl).replace(/#.*$/, "");
  // a URL given explicitly is taken as is: e.g. another checkout's server for "before"
  if (!positional[1]) await assertOwnDevServer(base);
  const only = args
    .find((a) => a.startsWith("--only="))
    ?.slice(7)
    .split(",");
  const outDir = new URL(`../../../data/style-reference/${label}/`, import.meta.url);
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  for (const variant of VARIANTS) {
    const mobile = variant.device === "mobile";
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1400, height: 900 },
      deviceScaleFactor: mobile ? 2 : 1,
      colorScheme: variant.scheme,
      locale: "de-DE",
      // the normal map at the device's resolution, not the lite one for a CPU renderer
      storageState: fullMapStorage(base),
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => console.log(`[pageerror] ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") console.log(`[console.error] ${msg.text()}`);
    });
    for (const view of VIEWS) {
      if (only && !only.includes(view.name)) continue;
      const file = `${view.name}-${variant.scheme}-${variant.device}.png`;
      await shoot(
        page,
        `${base}#map=${view.zoom}/${view.lat}/${view.lon}`,
        new URL(file, outDir).pathname,
        view.layers,
      );
      console.log(`saved ${label}/${file}`);
    }
    await context.close();
  }
  await browser.close();
}
