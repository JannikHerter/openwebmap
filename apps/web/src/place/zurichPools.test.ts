import { expect, it } from "vitest";
import { poolForCard, zurichPoolId } from "./zurichPools.ts";

const now = Date.parse("2026-12-20T09:40Z");
const live = { updated: "2026-12-20T09:32:28.512Z", count: 88, level: 2 };

it("only matches the pool, even when its stop has the same name", () => {
  const place = {
    id: "way/37919724",
    name: "Hallenbad Oerlikon",
    lngLat: [8.55658, 47.41016] as [number, number],
  };
  expect(zurichPoolId({ ...place, osm: { type: "way", id: 37919724 } })).toBe("SSD-7");
  expect(zurichPoolId({ ...place, osm: { type: "way", id: 755986847 } })).toBeUndefined();
  expect(zurichPoolId({ ...place, osm: { type: "node", id: 37919724 } })).toBeUndefined();
});

it("shows live data during warm-up, compares only within its hour and expires after 30 minutes", () => {
  expect(poolForCard({ live }, undefined, now)?.liveCount).toBe(88);
  const next = poolForCard({ live }, undefined, now + 21 * 60_000);
  expect(next?.live).toBe(live);
  expect(next?.liveCount).toBeUndefined();
  expect(poolForCard({ live }, undefined, now + 30 * 60_000)).toBeUndefined();
});

it("masks non-public hours in Zürich time but keeps partly open hours", () => {
  const typical = {
    id: "SSD-4",
    since: "2026-12-06",
    week: Array.from({ length: 7 }, () => Array(24).fill(142)),
  };
  const card = poolForCard({ live, typical }, "Su 10:35-12:00", now);
  expect(card?.live).toBeUndefined(); // the reading predates opening
  expect(card?.chart?.week[6]?.slice(9, 13)).toEqual([null, 142, 142, null]);
  expect(card?.chart?.week[0]?.[11]).toBeNull();
});
