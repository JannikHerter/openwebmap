import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import { candidates, rankParking } from "./parkWalk.ts";

const to: LngLat = [7, 51];
const trip = { from: [6.99, 51] as LngLat, beforeS: 60 };
const park = (i: number, tags: Record<string, string> = {}): Place => ({
  id: String(i),
  name: `Park ${i}`,
  lngLat: [7 + i * 0.001, 51],
  category: "amenity=parking",
  tags: { access: "yes", ...tags },
});

test("only public and suitable, even where an operator has counts", () => {
  const places = [
    park(1, { access: "private" }),
    park(2, { access: "customers" }),
    { ...park(3), tags: {} },
    park(4, { motorcar: "no" }),
    park(5, { maxheight: "1,8 m" }),
    park(6, { maxstay: "15 min" }),
    park(7, { "access:conditional": "permit @ (Mo)" }),
    park(8),
    park(9),
    park(10),
    park(11),
  ];
  const sites = [
    { id: "closed", name: "", source: "rdw" as const, lngLat: [7.008, 51] as LngLat, open: false },
    { id: "full", name: "", source: "rdw" as const, lngLat: [7.009, 51] as LngLat, free: 0 },
    { id: "low", name: "", source: "rdw" as const, lngLat: [7.01, 51] as LngLat, maxHeightM: 1.9 },
  ];
  expect(candidates(places, sites, to).map((p) => p.place.id)).toEqual(["11"]);
});

test("by total, open at local arrival and long enough for the walk back", () => {
  const parks = candidates(
    Array.from({ length: 12 }, (_, i) => park(i + 1, { opening_hours: "Mo-Fr 09:00-18:00" })),
    [],
    to,
  );
  expect(parks).toHaveLength(8);
  const now = Date.parse("2026-03-10T16:30:00Z");
  const rows = rankParking(
    parks,
    trip,
    [120, 180, null, 1800, 300, 360],
    [420, 60, 30, 60, null, 800],
    now,
  );
  expect(rows.map((p) => p.place.id)).toEqual(["2", "1"]);
  expect(rows[0]?.at).toBe(now + 240000);
  expect(rankParking(parks, { ...trip, arriveBy: now + 3600000 }, [120], [60], now)).toEqual([]);
});
