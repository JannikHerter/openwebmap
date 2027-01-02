// @vitest-environment page
import type {
  OccupancyResponse,
  ParkingResponse,
  ParkingTypical,
  WeeklyOccupancy,
} from "@openwebmap/shared";
import { expect, test } from "vitest";
import { change, openApp, screen, tick, waitFor, within } from "../test/app.tsx";

/** A chart of the hours of a day, learnt from the operator's counts: car parks and other venues. */

const SUNDAY_1040 = "2026-12-20T09:40Z";

/** Seven days of 24 hours, Monday first. */
const weekOf = (count: (day: number, hour: number) => number | null): WeeklyOccupancy["week"] =>
  Array.from({ length: 7 }, (_, day) => Array.from({ length: 24 }, (_, h) => count(day, h)));

test("a car park's card shows how full it usually is, from the operator's counts", async () => {
  const site: ParkingResponse["sites"][number] = {
    id: "mobidata-bw:900",
    name: "P4 Am Bahnhof",
    lngLat: [7.8429173, 47.9989705],
    capacity: 300,
    free: 30,
    updated: "2026-12-20T09:38:00Z",
    source: "mobidata-bw",
  };
  let online = true;
  const { $, $$, asked } = await openApp(
    "/?place=7.8429173,47.9989705&name=P4%20Am%20Bahnhof&cat=amenity=parking#map=17/47.999/7.843",
    {
      now: SUNDAY_1040,
      routes: {
        "/api/places/v1/parking": () =>
          online ? { sites: [site] } : new Response("", { status: 503 }),
        // usually 40 % taken at every hour from 6 to 22: 90 % now is fuller than usual
        "/api/places/v1/parking/typical": {
          id: site.id,
          week: weekOf((_, h) => (h >= 6 && h <= 22 ? 40 : null)),
          since: "2026-11-15",
        } satisfies ParkingTypical,
      },
    },
  );
  await waitFor(() => expect($(".usual-occupancy")).not.toBeNull());
  const usual = $(".usual-occupancy") as HTMLElement;
  expect(asked("/api/places/v1/parking/typical")[0]?.searchParams.get("id")).toBe(site.id);
  expect(usual.textContent).toContain("How full it usually is");
  // 17 hours (6–22), one bar each, with the hour and value on hover
  expect($$(".usual-col")).toHaveLength(17);
  expect($(".usual-col")?.title).toMatch(/usually 40% full/);
  expect(usual.textContent).toContain("Learnt from the operator's live counts since");
  expect(usual.textContent).toContain("Fuller than usual");
  // Keep the history, but stop comparing it with a count we couldn't refresh.
  online = false;
  await tick(120_000);
  expect($(".usual-live")).toBeNull();
  expect(usual.textContent).not.toContain("Fuller than usual");
  expect($$(".usual-col")).toHaveLength(17);
  // another day keeps the same axis
  await change(within(usual).getByRole("combobox", { name: "Day" }), "Wednesday");
  expect($$(".usual-col")).toHaveLength(17);
});

test("a venue's card shows its operator's counts, scale and credit without inferring capacity", async () => {
  const sunday = [20, 42, 75, 96, 142, 128, null, 65, 50, 93, 88, 52, 43, 61, 58, 15];
  const { $$, asked } = await openApp(
    "/?place=8.5328679,47.3720874&name=Hallenbad%20City&osm=w10696509&cat=leisure%3Dsports_centre",
    {
      now: SUNDAY_1040,
      routes: {
        "/api/search/api": {
          type: "FeatureCollection",
          features: [
            {
              geometry: { type: "Point", coordinates: [8.5328679, 47.3720874] },
              properties: {
                ...{ osm_type: "W", osm_id: 10696509, name: "Hallenbad City" },
                ...{ osm_key: "leisure", osm_value: "sports_centre" },
                extra: { opening_hours: "Mo-Su 06:00-22:00" },
              },
            },
          ],
        },
        "/api/places/v1/occupancy": {
          venues: {
            w10696509: {
              source: "City of Testing (CC0)",
              timeZone: "Europe/Zurich",
              live: {
                updated: "2026-12-20T09:32:28.512Z",
                until: "2026-12-20T10:02:28.512Z",
                level: { value: 2, of: 4 },
                count: 88,
              },
              typical: {
                id: "city:1",
                since: "2026-12-06",
                week: weekOf((day, h) => (day === 6 ? (sunday[h - 6] ?? null) : null)),
              },
            },
          },
        } satisfies OccupancyResponse,
      },
    },
  );
  const venue = await screen.findByRole("region", { name: "How busy it is" });
  expect(venue.textContent).toContain("Level 2 of 4 · Sensor count 88");
  expect(venue.textContent).toContain("now 88, usually 142");
  expect($$(".usual-live")).toHaveLength(1);
  expect($$(".usual-col.current").map((col) => col.title)).toEqual([
    expect.stringContaining("usual sensor count 142"),
  ]);
  expect(venue.textContent).toContain("Source: City of Testing (CC0)");
  expect(within(venue).getAllByRole("link", { name: "CC0" })).toHaveLength(1);
  // the same request for every card: it doesn't say which place is open
  const queries = asked("/api/places/v1/occupancy").map((url) => url.search);
  expect(new Set(queries)).toEqual(new Set([""]));
  await change(within(venue).getByRole("combobox", { name: "Day" }), "Monday");
  expect(venue.textContent).toContain("Not counted on this day yet");
  expect($$(".usual-live")).toHaveLength(0);
});
