// @vitest-environment happy-dom
import type { FuelResponse, FuelStation } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { button, change, click, fill, openApp, screen, waitFor, within } from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";

/** Fuel prices in the list and on the card. The prices are made up. */

const FUEL = "/api/places/v1/fuel";
const NEAR_NOW = new Date(Date.now() - 20 * 60_000).toISOString();

const station = (n: number, rest: Omit<FuelStation, "id" | "source">): FuelStation => ({
  id: `mtsk:0e2a1c3b-0000-4000-8000-00000000000${n}`,
  source: "example",
  ...rest,
});
const stations = [
  station(1, {
    name: "Esso Gneisenaustraße",
    brand: "ESSO",
    address: "Gneisenaustraße 106, 10961 Berlin",
    lngLat: [13.39012, 52.49287],
    prices: { e5: 1.789, e10: 1.729, diesel: 1.659 },
    updated: NEAR_NOW,
  }),
  station(2, {
    name: "JET BERLIN KREUZBERGSTR. 41",
    brand: "JET",
    address: "Kreuzbergstr. 41, 10965 Berlin",
    lngLat: [13.37462, 52.48941],
    prices: { e5: 1.749, e10: 1.689, diesel: 1.619 },
  }),
  station(4, {
    name: "Freie Tankstelle Hornstraße",
    address: "Hornstraße 3, 10963 Berlin",
    lngLat: [13.38072, 52.49668],
    prices: { diesel: 1.599 },
  }),
];
const max: FuelResponse["max"] = [
  {
    country: "be",
    prices: { e10: 1.825, e5: 1.84, super98: 1.878, diesel: 2.223, lpg: 1.003 },
    validFrom: "2026-12-05",
    source: "statbel",
  },
  {
    country: "lu",
    prices: { e10: 1.604, super98: 1.698, diesel: 1.831, lpg: 0.877 },
    validFrom: "2026-12-04",
    source: "statec",
  },
];

/** What the geocoder knows: OSM's gas stations. */
const osm = (id: number, name: string, coordinates: [number, number], countrycode: string) => ({
  geometry: { type: "Point", coordinates },
  properties: {
    osm_type: "N",
    osm_id: id,
    osm_key: "amenity",
    osm_value: "fuel",
    name,
    countrycode,
  },
});
const found = (...features: object[]) => ({ type: "FeatureCollection", features });

test("gas stations show their prices, sort by the cheapest and take reports of wrong data", async () => {
  const sent: unknown[] = [];
  const { $, $$ } = await openApp("/#map=15/52.4925/13.3850", {
    routes: {
      "/api/search/*": found(osm(1, "Esso", [13.3901, 52.4929], "DE")),
      [FUEL]: { stations, max } satisfies FuelResponse,
      [`${FUEL}/complaints`]: async (request) => {
        sent.push(await bodyOf(request));
        return { ok: true };
      },
    },
  });
  await click(button("Gas stations"));
  const prices = () => $$(".category .fuel-price").map((el) => el.textContent);
  await waitFor(() => expect(prices()).toContain("Super E10 1.729 €"));
  // a station only the feed knows is listed too
  const rows = () => $$(".category .list-item").map((el) => el.textContent);
  expect(rows()).toContainEqual(expect.stringContaining("Freie Tankstelle Hornstraße"));
  expect($(".category .fuel-source")?.textContent).toContain(
    "Markttransparenzstelle für Kraftstoffe (MTS-K)",
  );
  await click(button("Cheapest first"));
  expect(prices()[0]).toBe("Super E10 1.689 €");
  await click(button("Diesel"));
  expect(prices()[0]).toBe("Diesel 1.599 €");

  await click($$(".category .list-item").find((el) => el.textContent?.includes("Esso")));
  await waitFor(() => expect($(".fuel-info")).not.toBeNull());
  const card = $(".fuel-info") as HTMLElement;
  expect(card.textContent).toContain("Fuel prices");
  expect(card.textContent).toContain("Example data, not real prices");
  expect(card.textContent).toContain("Reported for Esso Gneisenaustraße, Gneisenaustraße 106");
  expect(card.textContent).toContain("Markttransparenzstelle für Kraftstoffe (MTS-K)");

  // wrong data goes to the complaints office (§ 7 MTSKraftV)
  await click(within(card).getByRole("button", { name: "Report wrong data" }));
  const dialog = await screen.findByRole("dialog", { name: "Report wrong data" });
  await change(within(dialog).getByLabelText("What is wrong?"), "Price of Diesel");
  await fill(within(dialog).getByLabelText("Price at the pump (€/l)"), "1,639");
  await click(within(dialog).getByRole("button", { name: "Send report" }));
  await waitFor(() =>
    expect(dialog.textContent).toContain("Thank you! Your report has been saved."),
  );
  expect(sent).toEqual([{ station: stations[0]?.id, type: "wrongPriceDiesel", price: 1.639 }]);
});

test("Belgian gas stations show the official maximum prices", async () => {
  const { $, $$ } = await openApp("/#map=15/50.8466/4.3528", {
    routes: {
      "/api/search/*": found(osm(2, "Q8", [4.353, 50.8467], "BE")),
      [FUEL]: { stations: [], max } satisfies FuelResponse,
    },
  });
  await click(button("Gas stations"));
  await waitFor(() =>
    expect($$(".category .fuel-max").map((el) => el.textContent)).toEqual([
      "Super E10 max. price 1.825 €",
    ]),
  );
  expect($(".category .fuel-source")?.textContent).toContain("Statbel");
  // no station prices: no sorting by them
  expect(screen.queryByRole("button", { name: "Cheapest first" })).toBeNull();
  await click($(".category .list-item"));
  await waitFor(() => expect($(".fuel-info")).not.toBeNull());
  const card = $(".fuel-info") as HTMLElement;
  expect(card.textContent).toContain("Maximum prices");
  expect(card.textContent).toContain("Official maximum prices in Belgium from Dec 5");
  expect(card.textContent).toMatch(/Diesel.*2\.223 €/);
  // the source's page and its licence, each a link
  const links = within(card).getAllByRole<HTMLAnchorElement>("link");
  expect(links.map((a) => a.href)).toEqual(
    expect.arrayContaining([
      "https://creativecommons.org/licenses/by/4.0/",
      expect.stringMatching(/^https:\/\/economie\.fgov\.be\//),
    ]),
  );
});
