// @vitest-environment happy-dom
import type { PlaceMediaResponse, WarningsResponse } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import { click, openApp, screen, waitFor, within } from "../test/app.tsx";

test("place card: Wikidata's address instead of the nearest street, phone, copy buttons", async () => {
  const writeText = vi.fn(async () => {});
  // as it is for the Rijksmuseum: its OSM area has no addr:* and no phone, the geocoder
  // answers the nearest street
  const { $, $$ } = await openApp(
    "/?place=4.885040,52.359843&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum",
    {
      routes: {
        "/api/search/*": {
          type: "FeatureCollection",
          features: [
            {
              geometry: { type: "Point", coordinates: [4.88504, 52.359843] },
              properties: {
                ...{ osm_type: "W", osm_id: 29989787, osm_key: "tourism", osm_value: "museum" },
                ...{
                  type: "house",
                  name: "Rijksmuseum",
                  street: "Paulus Potterstraat",
                  postcode: "1071CX",
                },
                ...{ city: "Amsterdam", country: "Netherlands", countrycode: "NL" },
              },
            },
          ],
        },
        "/api/places/v1/media": {
          photos: [],
          contact: {
            address: "Museumstraat 1",
            postcode: "1071XX",
            phone: "+31-20-674-7352",
            source: "Wikidata",
            url: "https://www.wikidata.org/wiki/Q190804",
          },
        } satisfies Partial<PlaceMediaResponse>,
      },
    },
  );
  vi.spyOn(navigator, "clipboard", "get").mockReturnValue({ writeText } as never);
  const full = "Museumstraat 1, 1071XX Amsterdam, Netherlands";
  const row = () =>
    $$(".place-details li").find((li) => li.textContent?.includes(full)) as HTMLElement;
  await waitFor(() => expect($(".place-details")?.textContent).toContain(full));
  expect(within(row()).getByRole<HTMLAnchorElement>("link", { name: "Wikidata" }).href).toBe(
    "https://www.wikidata.org/wiki/Q190804",
  );
  expect($(".place-details")?.textContent).not.toContain("Paulus Potterstraat");
  expect(screen.getByRole<HTMLAnchorElement>("link", { name: "+31-20-674-7352" }).href).toBe(
    "tel:+31206747352",
  );
  await click(within(row()).getByRole("button", { name: "Copy address" }));
  await waitFor(() => expect(within(row()).getByRole("status").textContent).toBe("Copied"));
  expect(writeText.mock.calls).toEqual([[full]]);
});

test("KNMI warnings show the publisher's text in the UI language", async () => {
  await openApp("/?place=4.8951,52.3731&name=Dam", {
    routes: {
      "/api/places/v1/warnings": {
        warnings: [
          {
            id: "knmi:1",
            group: "SLIPPERINESS",
            severity: "moderate",
            headline: "Code geel: gladheid",
            lang: "nl",
            translations: { en: { headline: "Code yellow: icy roads", description: "Take care." } },
            expires: "2099-01-01T08:00:00Z",
            source: "knmi",
          },
        ],
      } satisfies WarningsResponse,
    },
  });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(card.textContent).toContain("Code yellow: icy roads");
  expect(card.textContent).toContain("Take care.");
  expect(card.textContent).not.toContain("Code geel");
  expect(card.textContent).toContain("KNMI");
});
