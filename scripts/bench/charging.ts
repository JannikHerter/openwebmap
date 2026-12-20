/**
 * Isolated replay, no feed requests. Compare the same synthetic snapshot and subsequent
 * small updates with another version of the service. Run in separate Node processes.
 *
 *   node --expose-gc --max-old-space-size=512 scripts/bench/charging.ts [sites] [charging source dir] [--reload]
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const total = Number(process.argv[2] ?? 46_500);
const args = process.argv.slice(3);
const src = resolve(args.find((arg) => !arg.startsWith("--")) ?? "apps/places/src/charging");
const { ChargingStore } = await import(join(src, "store.ts"));
const { OcpdbFeed } = await import(join(src, "ocpdb-feed.ts"));
const data = resolve("data/research");
mkdirSync(data, { recursive: true });
const cache = mkdtempSync(join(data, "charging-"));
const snap = "2026-12-01T10:00:00Z";
const fake = async (input: string) => {
  const url = new URL(input);
  if (url.pathname.endsWith("/v1/sources"))
    return Response.json({
      items: [
        {
          uid: "datex2_example",
          name: "Beispiel",
          attribution_license: "cc-zero",
          realtime_status: "ACTIVE",
          static_status: "ACTIVE",
        },
      ],
    });
  if (url.pathname.endsWith("/tariffs")) return Response.json({ items: [] });
  if (!url.pathname.endsWith("/locations")) throw new Error(url.href);
  const from = Number(url.searchParams.get("offset") ?? 0);
  const count = Math.min(total - from, Number(url.searchParams.get("limit")));
  const items = Array.from({ length: count }, (_, i) => {
    const id = from + i;
    return {
      id,
      name: `Ladesäule ${id}`,
      address: `Hauptstraße ${id % 50}`,
      operator: { name: "Beispiel GmbH" },
      coordinates: { lon: 6 + (id % 500) * 0.014, lat: 47 + Math.floor(id / 500) * 0.021 },
      evses: [0, 1, 2].map((j) => ({
        uid: `uid-${id}-${j}`,
        evse_id: `DE*OWM*E${id}*${j}`,
        modified_at: snap,
        status: j ? "AVAILABLE" : "CHARGING",
        status_last_updated: snap,
        connectors: [
          { standard: "IEC_62196_T2", power_type: "AC_3_PHASE", max_electric_power: 22_000 },
        ],
      })),
    };
  });
  return Response.json({ items, total_count: total });
};

try {
  const store = new ChargingStore("benchmark", fake);
  const feed = new OcpdbFeed(store, "benchmark", fake, cache, { retryMs: 0 });
  await feed.snapshot();
  if (feed.size.sites !== total || feed.size.evses !== 3 * total)
    throw new Error("incomplete snapshot");
  globalThis.gc?.();
  const peak = process.resourceUsage().maxRSS;
  const heap = process.memoryUsage().heapUsed;
  let reloadedHeap: number | undefined;
  if (args.includes("--reload")) {
    // Keep serving while a fresh snapshot is processed, then read the updated cache.
    await feed.snapshot();
    globalThis.gc?.();
    if (!feed.loadCached() || feed.size.sites !== total || feed.size.evses !== 3 * total)
      throw new Error("incomplete reloaded snapshot");
    globalThis.gc?.();
    reloadedHeap = process.memoryUsage().heapUsed;
  }
  const subset = Array.from({ length: 5200 }, (_, i) => ({
    id: `ch-${i}`,
    source: "bfe",
    lngLat: [7 + (i % 200) * 0.02, 47 + Math.floor(i / 200) * 0.018],
    connectors: [{ plug: "ccs", powerKw: 110, dc: true, total: 1, available: 1 }],
  }));
  function refresh() {
    store.set("bfe", subset, new Date(snap));
  }
  refresh();
  const cpu = process.cpuUsage();
  for (let i = 0; i < 20; i++) refresh();
  const elapsed = process.cpuUsage(cpu);
  const digest = createHash("sha256");
  for (let i = 0; i < 100; i++) {
    const x = 6 + (i % 20) * 0.24,
      y = 47 + Math.floor(i / 20) * 0.2;
    digest.update(JSON.stringify(store.inBbox(x, y, x + 0.27, y + 0.24, 100).locations));
    digest.update(
      JSON.stringify(
        store.along(
          [
            [x, y],
            [x + 0.1, y + 0.1],
          ],
          1000,
          0,
          50,
        ).locations,
      ),
    );
  }
  console.log(
    JSON.stringify({
      sites: total,
      peakKiB: peak,
      heap,
      reloadedHeap,
      peakAfterUpdatesKiB: process.resourceUsage().maxRSS,
      cacheBytes: statSync(join(cache, "charging-ocpdb.json")).size,
      updateCpuMs: (elapsed.system + elapsed.user) / 20_000,
      digest: digest.digest("hex"),
    }),
  );
} finally {
  rmSync(cache, { recursive: true, force: true });
}
