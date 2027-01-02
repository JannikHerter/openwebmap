// @vitest-environment page
import type { Facility } from "@openwebmap/shared";
import { expect, test } from "vitest";
import type { Place } from "../search/photon.ts";
import { box, button, click, fill, openApp, option, waitFor } from "../test/app.tsx";
import { withFacilities } from "./facilities.ts";

const wc: Facility = {
  id: "facility:paris-toilets:1",
  kind: "toilets",
  location: "Market WC",
  access: "06h00 - 22h00",
  credit: "Ville de Paris (sanisettesparis, ODbL 1.0)",
  lngLat: [2.34, 48.86005],
  report: { date: "2026-12-26", working: false },
};
const at: Place = {
  id: "osm:1",
  name: "Market",
  category: "amenity=toilets",
  lngLat: [2.34, 48.86],
};
const park: Facility = {
  ...wc,
  id: "facility:paris-toilets:2",
  location: "Park WC",
  lngLat: [2.34, 48.862],
  report: { date: "2026-12-26", working: true },
};
test("no second pin or attribution to the wrong object for close or ambiguous matches", () => {
  const restricted = { ...at, tags: { access: "customers" } };
  for (const places of [[restricted], [at, { ...at, id: "other" }]])
    expect(withFacilities(places, [wc], at.lngLat, 1, (p) => p)).toEqual(places);
  expect(withFacilities([at], [wc, { ...wc, id: "b" }], at.lngLat, 1, (p) => p)).toEqual([at]);
  expect(withFacilities([], [wc, park], at.lngLat, 0.1, (p) => p)).toEqual([]);
});

test("Nearby keeps the OSM pin, reports a dated outage and credits a second toilet on its card", async () => {
  const { $, $$ } = await openApp("/#map=16/48.86/2.34", {
    routes: {
      "/api/search/reverse": {
        features: [
          {
            geometry: { coordinates: at.lngLat },
            properties: {
              osm_type: "N",
              osm_id: 1,
              osm_key: "amenity",
              osm_value: "toilets",
              name: "Market",
              extra: { opening_hours: "24/7" },
            },
          },
        ],
      },
      "/api/places/v1/facilities": [
        wc,
        park,
        { ...park, id: "another" },
        { ...park, id: "tap", kind: "drinking_water" },
      ],
      "/api/places/v1/reviews/summary": { summaries: [] },
    },
  });
  await click(button("Toilets"));
  await waitFor(() =>
    expect($$(".category .result-name").map((el) => el.textContent)).toEqual(["Market", "Park WC"]),
  );
  expect($(".place-list")?.textContent).toContain("Reported out of service · 2026-12-26");
  expect($(".category a[rel~=license]")?.getAttribute("href")).toBe(
    "https://opendatacommons.org/licenses/odbl/1-0/",
  );
  await click(button(/Park WC/));
  await waitFor(() => expect($(".place-facility")?.textContent).toContain("Ville de Paris"));
  expect($(".place-facility")?.textContent).toContain("06h00 - 22h00");
});

test("drinking water uses the search-only kind, even when the geocoder has no name", async () => {
  const { $ } = await openApp("/#map=16/48.86/2.34", {
    position: null,
    routes: {
      "/api/search/reverse": { features: [] },
      "/api/places/v1/facilities": [
        { ...park, kind: "drinking_water", location: "River tap" },
        park,
      ],
      "/api/places/v1/reviews/summary": { summaries: [] },
    },
  });
  await fill(box("Search places and addresses"), "drinking water");
  await click(await option(/^Drinking water/));
  await waitFor(() => expect($(".category .result-name")?.textContent).toBe("River tap"));
  expect($(".place-list")?.textContent).not.toContain("Park WC");
});
