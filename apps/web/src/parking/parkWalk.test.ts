import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import { candidates, rankParking } from "./parkWalk.ts";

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
    park(8, { opening_hours: "Mo-Fr 09:00-18:00" }),
    park(9),
    park(10),
    park(11),
  ];
  const sites = [
    { id: "closed", name: "", source: "rdw" as const, lngLat: [7.008, 51] as LngLat, open: false },
    { id: "full", name: "", source: "rdw" as const, lngLat: [7.009, 51] as LngLat, free: 0 },
    { id: "low", name: "", source: "rdw" as const, lngLat: [7.01, 51] as LngLat, maxHeightM: 1.9 },
  ];
  expect(candidates(places, sites, false).map((p) => p.place.id)).toEqual(["11"]);
  const later = candidates(places, sites, true);
  expect(later.map((p) => p.place.id)).toEqual(["8", "9", "11"]);
  const departAt = Date.parse("2026-03-10T11:00:00Z");
  expect(
    rankParking(later, { ...trip, departAt }, [120], [0], departAt - 43200000)[0]?.place.id,
  ).toBe("8");
});

test("by total, open at local arrival and long enough for the walk back", () => {
  const parks = candidates(
    Array.from({ length: 12 }, (_, i) => park(i + 1, { opening_hours: "Mo-Fr 09:00-18:00" })),
    [],
    false,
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
