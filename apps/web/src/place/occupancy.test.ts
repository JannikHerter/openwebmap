import type { VenueOccupancy } from "@openwebmap/shared";
import { afterEach, expect, it, vi } from "vitest";
import { loadCore } from "../engine/core.ts";
import { fetchOccupancy, occupancyForCard } from "./occupancy.ts";

const now = Date.parse("2026-12-20T09:40Z");
const live = {
  updated: "2026-12-20T09:32:28.512Z",
  until: "2026-12-20T10:02:28.512Z",
  count: 88,
  level: { value: 2, of: 4 },
};
const venue: VenueOccupancy = { source: "City (CC0)", timeZone: "Europe/Zurich", live };

const hours = (value: string) => ({ value, lngLat: [8.54, 47.37] as [number, number] });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks for all venues at once and picks the exact object here", async () => {
  vi.useFakeTimers({ now });
  const library = { ...venue, source: "University (CC BY 4.0)" };
  const fetched = vi.fn(async (_url: string) =>
    Response.json({ venues: { w1: venue, n1: library } }),
  );
  vi.stubGlobal("fetch", fetched);
  expect(await fetchOccupancy({ type: "way", id: 1 })).toEqual(venue);
  expect(await fetchOccupancy({ type: "node", id: 1 })).toEqual(library);
  expect(await fetchOccupancy({ type: "way", id: 2 })).toBeUndefined();
  expect(fetched.mock.calls.map(([url]) => url)).toEqual(["/api/places/v1/occupancy"]);
  // new counts after a minute, a place without any isn't asked for again as soon
  vi.setSystemTime(now + 61_000);
  await fetchOccupancy({ type: "way", id: 2 });
  expect(fetched).toHaveBeenCalledTimes(1);
  await fetchOccupancy({ type: "way", id: 1 });
  expect(fetched).toHaveBeenCalledTimes(2);
});

it("shows live data during warm-up, compares only within its hour and until it expires", () => {
  expect(occupancyForCard(venue, undefined, now)?.liveCount).toBe(88);
  const next = occupancyForCard(venue, undefined, now + 21 * 60_000);
  expect(next?.live).toBe(live);
  expect(next?.liveCount).toBeUndefined();
  expect(occupancyForCard(venue, undefined, now + 30 * 60_000)).toBeUndefined();
});

it("masks closed hours on the venue's clock but keeps partly open hours", async () => {
  await loadCore();
  const typical = {
    id: "city:1",
    since: "2026-12-06",
    week: Array.from({ length: 7 }, () => Array(24).fill(142)),
  };
  const card = occupancyForCard({ ...venue, typical }, hours("Su 10:35-12:00"), now);
  expect(card?.live).toBeUndefined(); // the reading predates opening
  expect(card?.chart?.week[6]?.slice(9, 13)).toEqual([null, 142, 142, null]);
  expect(card?.chart?.week[0]?.[11]).toBeNull();
  // the feed is down: the chart stays
  expect(occupancyForCard({ ...venue, live: undefined, typical }, undefined, now)).toEqual({
    chart: typical,
  });
  // an hour earlier in London: still closed there, open in Zürich
  expect(occupancyForCard(venue, hours("Su 10:00-12:00"), now)?.live).toBe(live);
  const london = { ...venue, timeZone: "Europe/London" };
  expect(occupancyForCard(london, hours("Su 10:00-12:00"), now)).toBeUndefined();
});
