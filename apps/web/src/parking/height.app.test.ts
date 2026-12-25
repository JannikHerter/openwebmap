// @vitest-environment page
import type { ParkingSite } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { openApp, waitFor } from "../test/app.tsx";

/** A car park's card, with what the search index and the operators' feed say about it. */
async function openCard(maxheight: string | undefined, site?: Partial<ParkingSite>) {
  const app = await openApp("/?place=6.5708,53.2192&name=Forum&osm=w5&cat=amenity=parking", {
    routes: {
      "/api/places/v1/parking": {
        sites: site
          ? [{ id: "rdw:1", name: "Forum", lngLat: [6.5708, 53.2192], source: "rdw", ...site }]
          : [],
      },
      "/api/search/api": {
        features: [
          {
            geometry: { coordinates: [6.5708, 53.2192] },
            properties: {
              name: "Forum",
              osm_type: "W",
              osm_id: 5,
              osm_key: "amenity",
              osm_value: "parking",
              extra: maxheight ? { maxheight } : {},
            },
          },
        ],
      },
    },
  });
  return () => app.$(".charging-info")?.textContent ?? "";
}

test("a car park's card says how high a vehicle may be, and whose number that is", async () => {
  const card = await openCard(undefined, { maxHeightM: 2.1, free: 12, capacity: 344 });
  await waitFor(() => expect(card()).toContain("Max. height 2.10 m · RDW"));
  expect(card()).toContain("12 of 344 spaces free");
});

test("without a live count the operator's height still names its licence", async () => {
  const card = await openCard(undefined, { maxHeightM: 2.1 });
  await waitFor(() => expect(card()).toBe("Max. height 2.10 m · RDWSource: RDW (CC0)"));
});

test("of two heights the lower one counts, also without a live count", async () => {
  const card = await openCard("2 m", { maxHeightM: 2.1 });
  await waitFor(() => expect(card()).toBe("Max. height 2.00 m · OpenStreetMap"));
});
