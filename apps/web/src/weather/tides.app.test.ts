// @vitest-environment page
import type { Tides, TidesResponse } from "@openwebmap/shared/tides";
import { afterEach, expect, test, vi } from "vitest";
import { click, openApp, screen, tick, waitFor } from "../test/app.tsx";

const TIDES = "/api/places/v1/tides";
const BEACH = "/?place=4.265000,52.107000&name=Scheveningen%20Beach&cat=natural=beach";
const tides: Tides = {
  // (in a far year's summer time)
  events: [
    { time: "2099-06-30T12:47:00.000Z", high: true, heightM: 1.38 },
    { time: "2099-06-30T21:01:00.000Z", high: false, heightM: -0.54 },
    { time: "2099-06-30T23:21:00.000Z", high: true, heightM: 1.12 },
    { time: "2099-07-01T07:30:00.000Z", high: false },
  ],
  station: "Scheveningen <b>",
  distanceM: 891,
  datum: "NAP",
  source: "Rijkswaterstaat",
};
const answer = (more: Partial<Tides> = {}) => ({
  routes: { [TIDES]: { tides: { ...tides, ...more } } satisfies TidesResponse },
});

afterEach(() => void vi.useRealTimers());

test("a beach's card says when high and low water are, from which station, and what not to use it for", async () => {
  const { asked } = await openApp(BEACH, answer());
  const row = (await screen.findAllByText(/High water/))[0]?.closest("summary");
  // on the clock of the place
  expect(row?.textContent).toMatch(/High water 2:47\sPM.*Low water 11:01\sPM/);
  expect(row?.textContent).toContain("Station Scheveningen <b>, 900 m away · Not for navigation");
  expect(asked(TIDES).at(-1)?.search).toBe("?lat=52.10700&lon=4.26500");
  await click(row);
  const list = screen.getByRole("list", { name: "Tides" });
  expect([...list.children].map((li) => li.textContent)).toEqual([
    expect.stringMatching(/^TueHigh water 2:47\sPM1\.4 m$/),
    expect.stringMatching(/^Low water 11:01\sPM-0\.5 m$/),
    // the next day there, still the same in UTC
    expect.stringMatching(/^WedHigh water 1:21\sAM1\.1 m$/),
    // no height given
    expect.stringMatching(/^Low water 9:30\sAM$/),
  ]);
  const card = row?.closest("details");
  expect(card?.textContent).toContain("Heights are measured from: NAP.");
  expect(card?.textContent).toContain("20 minutes or more off the station's");
  expect(card?.textContent).toContain("wind and air pressure change times and heights");
  expect(card?.textContent).toContain("Rijkswaterstaat");
});

test("chart datum is explained, a tide worked out for the place says so, and the licence is linked", async () => {
  await openApp(
    BEACH,
    answer({
      datum: "CD",
      adjusted: true,
      station: "Andenes",
      distanceM: 156_000,
      source: "Kartverket (CC BY 4.0)",
    }),
  );
  const row = (await screen.findAllByText(/High water/))[0]?.closest("details");
  expect(row?.textContent).toContain(
    "Station Andenes, 156 km away · adjusted to this place by the publisher · Not for navigation",
  );
  expect(row?.textContent).toContain("measured from: chart datum (about the lowest tide)");
  expect(row?.textContent).not.toContain("off the station's");
  expect(row?.querySelector("a")?.href).toContain("creativecommons.org/licenses/by/4.0");
});

test("a card left open goes on to the next tide, and says nothing after the last", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: Date.parse("2099-06-30T12:46:00Z") });
  await openApp(BEACH, answer());
  const row = () => screen.queryAllByText(/water/)[0]?.closest("summary")?.textContent;
  await waitFor(() => expect(row()).toMatch(/^.*High water 2:47/));
  await tick(2 * 60_000);
  expect(row()).toMatch(/^\s*Low water 11:01.*High water 1:21/);
  vi.setSystemTime(Date.parse("2099-07-01T06:00:00Z"));
  await tick(60_000);
  expect(row()).toBeUndefined();
});

test.each([
  ["without a tide", {}],
  ["by a server that doesn't know them yet", () => new Response("not found", { status: 404 })],
])("nothing is said %s", async (_, reply) => {
  const { asked } = await openApp(BEACH, { routes: { [TIDES]: reply } });
  await waitFor(() => expect(asked(TIDES).length).toBeGreaterThan(0));
  await screen.findByRole("heading", { name: "Scheveningen Beach" });
  expect(screen.queryByText(/High water/)).toBeNull();
});

test("a café by the sea doesn't ask", async () => {
  const { asked } = await openApp(BEACH.replace("natural=beach", "amenity=cafe"), answer());
  await screen.findByRole("heading", { name: "Scheveningen Beach" });
  expect(asked(TIDES)).toHaveLength(0);
});
