// @vitest-environment page
import { afterEach, expect, test, vi } from "vitest";
import { openApp, screen, waitFor, within } from "../test/app.tsx";

afterEach(() => vi.unstubAllEnvs());

const LINK = "/?place=-9.13940,38.71390&name=Caf%C3%A9+Krone&osm=n5";
/** A café in Lisbon with these tags. */
const cafe = (extra: Record<string, string>) => ({
  routes: {
    "/api/search/api": {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "Point", coordinates: [-9.1394, 38.7139] },
          properties: {
            ...{ osm_type: "N", osm_id: 5, osm_key: "amenity", osm_value: "cafe" },
            ...{ name: "Café Krone", countrycode: "PT", extra },
          },
        },
      ],
    },
  },
});

test("a card tells the floor, the kitchen's hours, the last check, dogs and its Instagram page", async () => {
  vi.stubEnv("TZ", "Europe/Lisbon");
  const { $, $$ } = await openApp(LINK, {
    // a Friday, 21:30 in Lisbon
    now: "2026-11-27T21:30:00Z",
    ...cafe({
      level: "2",
      opening_hours: "Mo-Su 10:00-23:00",
      "opening_hours:kitchen": "Mo-Su 12:00-21:00",
      "check_date:opening_hours": "2026-09-14",
      dog: "leashed",
      changing_table: "yes",
      "contact:instagram": "@cafe.krone",
    }),
  });
  await waitFor(() => expect($(".place-header")?.textContent).toContain("Café · Floor 2"));
  // the same clock as here: nothing to say about it
  expect($(".place-header")?.textContent).not.toContain("local time");
  const row = (text: string) =>
    $$(".place-details li").find((li) => li.textContent?.includes(text))?.textContent;
  await waitFor(() => expect(row("Kitchen")).toMatch(/^Kitchen: Closed · opens 12:00/));
  expect(row("Last checked")).toMatch(/^Open now · closes 11:00.*Last checked: September 2026$/);
  const features = within(screen.getByRole("list", { name: "Features" }));
  expect(features.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "Dogs on a lead",
    "Baby changing table",
  ]);
  const link = screen.getByRole<HTMLAnchorElement>("link", { name: "Instagram" });
  expect(link.href).toBe("https://instagram.com/cafe.krone");
  expect(link.rel).toBe("noopener noreferrer");
});

test("a card with none of it stays as short as before", async () => {
  vi.stubEnv("TZ", "Europe/Lisbon");
  const { $, $$ } = await openApp(LINK, {
    now: "2026-11-27T21:30:00Z",
    ...cafe({ level: "0", opening_hours: "24/7", "opening_hours:kitchen": "24/7" }),
  });
  await waitFor(() => expect($(".oh-state")?.textContent).toBe("Open now"));
  expect($(".place-header")?.textContent).not.toContain("Floor");
  expect($$(".place-details li").some((li) => li.textContent?.includes("Kitchen"))).toBe(false);
});

test("a place in another time zone shows its clock, which goes on", async () => {
  vi.stubEnv("TZ", "Europe/Berlin");
  const { $ } = await openApp(LINK, { now: "2026-11-27T13:05:30Z", ...cafe({}) });
  const header = () => $(".place-header")?.textContent;
  await waitFor(() => expect(header()).toMatch(/1:05.* local time · 1 h behind you/));
  await vi.advanceTimersByTimeAsync(31_000);
  await waitFor(() => expect(header()).toMatch(/1:06.* local time/));
});

test("outside Europe, where the zone is only a guess, the card shows no clock", async () => {
  vi.stubEnv("TZ", "Europe/Lisbon");
  const { $ } = await openApp("/?place=-74.0060,40.7128&name=New+York");
  await waitFor(() => expect($(".place-header")?.textContent).toContain("New York"));
  expect($(".place-header")?.textContent).not.toContain("local time");
});
