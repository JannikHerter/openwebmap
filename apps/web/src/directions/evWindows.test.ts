import type { ChargeLocation } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, expect, it, vi } from "vitest";
import { ChargingStore } from "../../../places/src/charging/store.ts";
import { cumulative, type LngLat } from "../lib/geo.ts";
import { ChargersUnavailableError, planChargingStops } from "./ev.ts";
import { chargersInWindow } from "./evWindows.ts";

// 770 km east. The small bend at the fourth stop disappears from the outer
// search. Two otherwise equal stations there reverse their distance order.
const shape: LngLat[] = Array.from({ length: 771 }, (_, i) => [
  6 + i * 0.0142,
  i === 280 ? 50.941 : 50.94,
]);
const cum = cumulative(shape);
const site = (i: number, lat = 50.942): ChargeLocation => ({
  id: String(i),
  source: "ndw",
  lngLat: [6 + i * 0.0142, lat],
  connectors: [{ dc: true, plug: "ccs", powerKw: 150, total: 4, available: 2 }],
});
const stops = [70, 140, 210, 280, 350, 420, 490, 560, 630, 700];
const sites = stops.map((i) => site(i, i === 280 ? 50.9412 : undefined));
const other = { ...site(280, 50.9401), id: "nearest to the outer line" };

function service(
  reply?: (wide: boolean, signal: AbortSignal) => Response | Promise<Response> | undefined,
) {
  const store = new ChargingStore("test");
  // Both appear in the lookup but neither can win. One needs too large a
  // detour, the other only has CHAdeMO.
  const detour = site(288, 50.956);
  const wrongPlug = site(289);
  for (const c of wrongPlug.connectors) c.plug = "chademo";
  store.set("ndw", [...sites, other, detour, wrongPlug]);
  const queries: number[] = [];
  let pending = 0;
  let peak = 0;
  vi.stubGlobal("fetch", async (url: string, init: { signal: AbortSignal }) => {
    const p = new URL(url, "http://localhost").searchParams;
    const line = decodePolyline(p.get("line") ?? "", 5);
    const radius = Number(p.get("within"));
    queries.push(radius);
    peak = Math.max(peak, ++pending);
    await Promise.resolve();
    pending--;
    const override = reply?.(radius > 2000, init.signal);
    if (override) return override;
    const sources = new Set(p.get("sources")?.split(","));
    return Response.json(store.along(line, radius, Number(p.get("minKw")), 300, sources));
  });
  return { queries, store, peak: () => peak };
}

afterEach(() => vi.unstubAllGlobals());

it("looks ahead in parallel but ranks on each original window and reads live states anew", async () => {
  const { queries, store, peak } = service();
  const plan = await planChargingStops(shape, 100);
  expect(plan).toEqual(
    sites.map((location) => ({ location, powerKw: 150, alongM: cum[Number(location.id)] })),
  );
  expect(queries.slice(0, 2)).toEqual([2000, 2000]);
  expect(queries.length).toBeLessThanOrEqual(6);
  expect(peak()).toBeGreaterThan(1);
  expect(peak()).toBeLessThanOrEqual(4);

  store.set("ndw", [
    ...sites.map((s) => ({ ...s, connectors: s.connectors.map((c) => ({ ...c, available: 0 })) })),
    other,
  ]);
  expect((await planChargingStops(shape, 100))?.[3]?.location).toEqual(other);
});

it("uses the service's own order on a distance tie, and its own window on a full answer", async () => {
  const line: LngLat[] = [
    [6, 50.94],
    [7, 50.94],
  ];
  expect(chargersInWindow([site(10), site(50)], line)).toBeUndefined();
  const { queries } = service((wide) =>
    wide ? Response.json({ locations: Array(300).fill(other) }) : undefined,
  );
  expect((await planChargingStops(shape, 100))?.map((s) => s.location)).toEqual(sites);
  expect(queries.filter((r) => r === 2000)).toHaveLength(stops.length);
});

it("keeps the original requests for short trips, manual stops and data saver", async () => {
  const { queries } = service();
  expect(await planChargingStops(shape, 1000)).toEqual([]);
  expect(queries).toEqual([]);
  expect(await planChargingStops(shape.slice(0, 281), 100)).toHaveLength(3);
  expect(await planChargingStops(shape, 100, undefined, [cum[140] as number])).toHaveLength(9);
  vi.stubGlobal("navigator", { connection: { saveData: true } });
  expect(await planChargingStops(shape, 100)).toHaveLength(10);
  expect(queries.every((r) => r === 2000)).toBe(true);
});

it("finishes an unsuccessful search without waiting for later requests", async () => {
  let first = true;
  let cancelled = false;
  service((wide, signal) => {
    if (!wide) return undefined;
    if (first) {
      first = false;
      return Response.json({ locations: [] });
    }
    return new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => {
        cancelled = true;
        reject(signal.reason);
      });
    });
  });
  expect(await planChargingStops(shape, 100)).toBeUndefined();
  expect(cancelled).toBe(true);
});

it("distinguishes a failed lookup from no charger and propagates cancellation", async () => {
  let offline = false;
  service((wide) => {
    if (wide) offline = true;
    return offline ? new Response(null, { status: 503 }) : undefined;
  });
  await expect(planChargingStops(shape, 100)).rejects.toBeInstanceOf(ChargersUnavailableError);
  const controller = new AbortController();
  service((wide) => {
    if (!wide) return undefined;
    controller.abort();
    return Response.json({ locations: [] });
  });
  await expect(planChargingStops(shape, 100, controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
});
