/**
 * Generate a synthetic hiking-routes file and measure index load, lookups and hot reload.
 * Run each measurement in a fresh process. See docs/research/2026-12-transit-capacity.md.
 *   node apps/transit/scripts/bench-hikes.ts generate <file> <regions>
 *   node --expose-gc --max-old-space-size=256 apps/transit/scripts/bench-hikes.ts run <file> <regions> [other-hikes.ts]
 *   node apps/transit/scripts/bench-hikes.ts reference <file> <regions> <old-hikes.ts>
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { encodePolyline } from "@openwebmap/shared/polyline";
import type { HikingRouteRow } from "../src/hikes.ts";

const [mode, file, size, source] = process.argv.slice(2);
const regions = Number(size);
if (
  !file ||
  !["generate", "run", "reference"].includes(mode ?? "") ||
  (mode === "reference" && !source) ||
  !Number.isInteger(regions) ||
  regions < 1 ||
  regions > 5
)
  throw new Error("expected generate|run|reference <file> <regions 1–5> [other-hikes.ts]");

const ROUTES = 34_538;
const CITIES = 90;
const QUERIES = 100_000;
const BATCH = 1_000;
let seed = 0x37ad0191;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const center = (region: number, city: number) => ({
  lon: 3 + (city % 10) * 1.35 - 45 * region,
  lat: 46 + Math.floor(city / 10) * 1.05 - 7 * region,
});

// Move between cities in batches as when testing stops reached from one starting point.
function query(i: number) {
  const batch = Math.floor(i / BATCH);
  const p = center(batch % regions, batch % CITIES);
  return { lat: p.lat + random() * 0.7, lon: p.lon + random() * 0.7 };
}
const radius = (i: number) => (i % 51 === 0 ? 2000 : 600);

async function* rows() {
  let total = 0;
  yield '{"routes":[\n';
  for (let i = 0; i < ROUTES * regions; i++) {
    const p = center(Math.floor(i / ROUTES), (i % ROUTES) % CITIES);
    let lon = p.lon + random() * 0.65;
    let lat = p.lat + random() * 0.65;
    const points: [number, number][] = [];
    let angle = random() * 2 * Math.PI;
    const count = 21 + Math.floor(random() * 109);
    total += count;
    for (let j = 0; j < count; j++) {
      points.push([lon, lat]);
      angle += random() * 1.7 - 0.85;
      lon += 0.002 * Math.cos(angle);
      lat += 0.0015 * Math.sin(angle);
    }
    const row = {
      id: `r${i}`,
      name: `Höhenweg • #${i}`,
      ref: `W${i}`,
      network: "nwn",
      lengthM: 16_000,
      line: encodePolyline(points, 5),
    };
    yield (i ? ",\n" : "") + JSON.stringify(row);
  }
  yield "\n]}";
  console.log(ROUTES * regions, "routes,", total, "points");
}

function memory(label: string) {
  global.gc?.();
  const { rss, heapUsed, arrayBuffers } = process.memoryUsage();
  const mb = (n: number) => (n / 1e6).toFixed(1);
  console.log(
    label,
    "MB rss",
    mb(rss),
    "peak",
    mb(process.resourceUsage().maxRSS * 1024),
    "heap",
    mb(heapUsed),
    "arrays",
    mb(arrayBuffers),
  );
}

const { HikingRoutes }: typeof import("../src/hikes.ts") = await import(
  source ? pathToFileURL(source).href : "../src/hikes.ts"
);
if (mode === "generate") {
  await pipeline(rows(), createWriteStream(file, { flags: "wx" }));
} else if (mode === "reference") {
  // The old index cannot load the whole file. Even with 128 maximum-length steps
  // and a 2 km search radius, these synthetic cities cannot reach one another.
  const batches = Array.from(
    { length: QUERIES / BATCH },
    (_, i) => (i % regions) * CITIES + (i % CITIES),
  );
  const cities = new Map<number, HikingRouteRow[]>(batches.map((city) => [city, []]));
  let n = 0;
  for await (const line of createInterface({ input: createReadStream(file) })) {
    if (line === '{"routes":[' || line === "]}") continue;
    const city = cities.get(Math.floor(n / ROUTES) * CITIES + ((n % ROUTES) % CITIES));
    if (city) {
      const row = JSON.parse(line.endsWith(",") ? line.slice(0, -1) : line) as HikingRouteRow;
      if (row.id !== `r${n}`) throw new Error("expected the generated hiking routes");
      city.push(row);
    }
    n++;
  }
  if (n !== ROUTES * regions) throw new Error(`expected ${ROUTES * regions} routes`);
  const digest = createHash("sha256");
  let hits = 0;
  for (const [batch, id] of batches.entries()) {
    const rows = cities.get(id) as HikingRouteRow[];
    const routes = new HikingRoutes(rows);
    for (let i = batch * BATCH; i < (batch + 1) * BATCH; i++) {
      const near = routes.near(query(i), radius(i));
      hits += near.size;
      // Undo the local renumbering before comparing with the full grid.
      digest.update(
        JSON.stringify(
          [...near].map(([r, hit]) => [Number((rows[r] as HikingRouteRow).id.slice(1)), hit]),
        ),
      );
    }
  }
  console.log("reference", hits, digest.digest("hex"));
} else {
  memory("baseline");
  const started = performance.now();
  const routes = await HikingRoutes.load(file);
  if (routes.size !== ROUTES * regions) throw new Error(`only loaded ${routes.size} routes`);
  console.log("load ms", Math.round(performance.now() - started), routes.size);
  memory("loaded");
  const queries = Array.from({ length: QUERIES }, (_, i) => query(i));
  for (let pass = 0; pass < 3; pass++) {
    const digest = createHash("sha256");
    const start = performance.now();
    let hits = 0;
    for (const [i, p] of queries.entries()) {
      const near = routes.near(p, radius(i));
      hits += near.size;
      if (!pass) digest.update(JSON.stringify([...near]));
    }
    console.log(
      "near",
      pass,
      Math.round(performance.now() - start),
      hits,
      pass ? "" : digest.digest("hex"),
    );
  }
  memory("after queries");
  const reloaded = await HikingRoutes.load(file);
  memory("reload");
  if (routes.size !== reloaded.size) throw new Error("incomplete reload");
}
