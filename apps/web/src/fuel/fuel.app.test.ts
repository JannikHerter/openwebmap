// @vitest-environment page
import type { FuelResponse, FuelStation } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import {
  act,
  button,
  change,
  click,
  fill,
  later,
  openApp,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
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

test("a cheaper price cannot move the station under a press", async () => {
  const refresh = later<FuelResponse>();
  const { $, asked } = await openApp("/#map=15/52.4925/13.3850", {
    now: Date.now(),
    routes: {
      "/api/search/*": found(osm(1, "Esso", [13.3901, 52.4929], "DE")),
      [FUEL]: vi.fn().mockReturnValueOnce({ stations, max }).mockReturnValue(refresh.promise),
    },
  });
  await click(button("Gas stations"));
  await click(await screen.findByRole("button", { name: "Cheapest first" }));
  const first = () => $(".category .list-item") as HTMLElement;
  const row = first();
  expect(row.textContent).toContain("JET");
  await tick(120_000);
  expect(asked(FUEL)).toHaveLength(2);
  const press = { bubbles: true, isPrimary: true, pointerId: 1, button: 0 };
  await act(async () => void row.dispatchEvent(new PointerEvent("pointerdown", press)));
  await refresh.resolve({
    stations: stations.map((s) => (s.brand === "ESSO" ? { ...s, prices: { e10: 1.659 } } : s)),
    max,
  });
  expect(first()).toBe(row);
  await act(async () => void row.dispatchEvent(new PointerEvent("pointercancel", press)));
  await waitFor(() => expect(first().textContent).toContain("Esso"));
  expect(first().textContent).toContain("Super E10 1.659 €");
});

function frenchPrices(): FuelResponse {
  const fr = (id: number, rest: Partial<FuelStation>): FuelStation => ({
    id: `fuel:fr:${id}`,
    name: "",
    lngLat: [3.304, 48.18763],
    country: "fr",
    prices: {},
    source: "fr",
    ...rest,
  });
  return {
    stations: [
      fr(89100001, {
        address: "84 ROUTE DE MAILLOT, 89100 SENS",
        prices: { diesel: 1.899, e10: 1.889, e85: 0.869 },
        updated: "2026-12-18T10:08+01:00",
        times: { e85: "2026-11-10T09:49+01:00" },
      }),
      fr(89100002, {
        address: "2 RUE DE LYON, 89100 SENS",
        lngLat: [3.31, 48.19],
        prices: { e10: 1.859 },
        updated: "2026-12-17T09:34+01:00",
      }),
    ],
    sources: {
      fr: {
        name: "prix-carburants.gouv.fr (Licence Ouverte 2.0)",
        url: "https://www.prix-carburants.gouv.fr/rubrique/opendata/",
        names: { e10: "SP95-E10", diesel: "Gazole" },
      },
    },
    max,
  };
}

test("returning to Gas stations refreshes the chosen fuel and order without a new search", async () => {
  const answer = frenchPrices();
  let offline = false;
  const { $, $$, asked } = await openApp("/#map=15/48.1876/3.3040", {
    now: "2026-12-18T10:10+01:00",
    routes: {
      "/api/search/*": found(osm(3, "TotalEnergies", [3.3042, 48.1877], "FR")),
      [FUEL]: () => (offline ? new Response("", { status: 503 }) : answer),
    },
  });
  await click(button("Gas stations"));
  await click(await screen.findByRole("button", { name: "Gazole" }));
  await click(button("Cheapest first"));
  const prices = () => $$(".category .fuel-price").map((el) => el.textContent);
  expect(prices()).toEqual(["Gazole 1.899 € Dec 18, 10:08 AM"]);
  const searches = asked("/api/search/*").length;
  const hidden = vi.spyOn(document, "hidden", "get");
  const show = (visible: boolean) =>
    act(async () => {
      hidden.mockReturnValue(!visible);
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await show(false);
  answer.stations = answer.stations.map((s, i) => ({
    ...s,
    prices: { ...s.prices, diesel: i === 0 ? 1.919 : 1.879 },
    updated: "2026-12-18T10:35+01:00",
  }));
  await tick(30 * 60_000);
  expect(asked(FUEL)).toHaveLength(1);
  await show(true);
  expect(prices()).toEqual(["Gazole 1.879 € Dec 18, 10:35 AM", "Gazole 1.919 € Dec 18, 10:35 AM"]);
  expect($(".category .list-item")?.textContent).toContain("2 RUE DE LYON");
  expect($(".category .fuel-source")?.textContent).toContain("prix-carburants.gouv.fr");
  expect(asked(FUEL)).toHaveLength(2);

  // No "cheapest" on a failed lookup. The next answer uses the same choices.
  offline = true;
  await tick(120_000);
  expect(prices()).toEqual([]);
  expect($(".category .result-name")?.textContent).toBe("TotalEnergies");
  expect($(".category .place-list")?.textContent).toContain("2 RUE DE LYON");
  expect($(".category .fuel-source")?.textContent).toContain(
    "Gas stations · Source: prix-carburants.gouv.fr",
  );
  offline = false;
  await tick(120_000);
  expect(prices()[0]).toBe("Gazole 1.879 € Dec 18, 10:35 AM");
  expect($(".category .fuel-source")?.textContent).toContain(
    "Fuel prices · Source: prix-carburants.gouv.fr",
  );
  expect(button("Gazole").getAttribute("aria-pressed")).toBe("true");
  expect(button("Cheapest first").getAttribute("aria-pressed")).toBe("true");
  expect(asked("/api/search/*")).toHaveLength(searches);
});

test("a country's open station prices come with its pump names, times and publisher", async () => {
  const answer = frenchPrices();
  const { $, $$, requests } = await openApp("/#map=15/48.1876/3.3040", {
    routes: {
      "/api/search/*": found(osm(3, "TotalEnergies", [3.3042, 48.1877], "FR")),
      [FUEL]: answer,
    },
  });
  await click(button("Gas stations"));
  const prices = () => $$(".category .fuel-price").map((el) => el.textContent);
  await waitFor(() =>
    expect(prices()).toEqual([
      "SP95-E10 1.889 € Dec 18, 10:08 AM",
      "SP95-E10 1.859 € Dec 17, 9:34 AM",
    ]),
  );
  // without this older apps would get them, and credit MTS-K
  expect(requests.some((r) => r.url.includes(FUEL) && r.url.includes("credits=1"))).toBe(true);
  expect($(".category .fuel-source")?.textContent).toContain("prix-carburants.gouv.fr");
  expect($(".category .fuel-source")?.textContent).not.toContain("MTS-K");
  expect($$(".category .list-item").map((el) => el.textContent)[1]).toContain("Gas station");
  await click(button("Gazole"));
  expect(prices()).toEqual(["Gazole 1.899 € Dec 18, 10:08 AM"]);

  await click($$(".category .list-item").find((el) => el.textContent?.includes("TotalEnergies")));
  await waitFor(() => expect($(".fuel-info")).not.toBeNull());
  const card = $(".fuel-info") as HTMLElement;
  expect([...card.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
    "SP95-E10 Dec 18, 10:08 AM1.889 €",
    "Gazole Dec 18, 10:08 AM1.899 €",
    "E85 Nov 10, 9:49 AM0.869 €",
  ]);
  expect(card.textContent).toContain("Reported for 84 ROUTE DE MAILLOT, 89100 SENS");
  const links = within(card).getAllByRole<HTMLAnchorElement>("link");
  expect(links.map((a) => a.href)).toEqual(
    expect.arrayContaining([
      "https://www.prix-carburants.gouv.fr/rubrique/opendata/",
      expect.stringMatching(/Licence-Ouverte-v2\.0\.pdf$/),
    ]),
  );
  // reports go to MTS-K, which has nothing to do with these
  expect(within(card).queryByRole("button", { name: "Report wrong data" })).toBeNull();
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
  expect(card.textContent).toContain("Belgium: official maximum prices from Dec 5");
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

test("the list and card label snapshot prices and never compare different currencies", async () => {
  const answer: FuelResponse = {
    stations: [
      {
        id: "fuel:is:ao_000",
        name: "Atlantsolía",
        country: "is",
        source: "is",
        currency: "ISK",
        lngLat: [-18.13523, 65.69913],
        prices: { petrol: 232.1, diesel: 300.9 },
        updated: "2026-12-25T18:30+00:00",
      },
      // A deliberately mixed answer to exercise the border case.
      {
        id: "fuel:ro:12",
        name: "Petrom",
        country: "ro",
        source: "ro",
        currency: "RON",
        lngLat: [-18.13524, 65.69915],
        prices: { petrol: 8.94 },
        updated: "2026-12-27T09:05+02:00",
      },
    ],
    sources: {
      is: {
        name: "Gasvaktin (MIT)",
        url: "https://github.com/gasvaktin/gasvaktin",
        names: { petrol: "Bensín 95" },
        snapshot: true,
      },
      ro: {
        name: "CeCarburant (CC BY 4.0)",
        url: "https://cecarburant.ro",
        names: { petrol: "Benzină standard" },
      },
    },
    max: [],
  };
  const { $, $$, requests } = await openApp("/#map=15/65.6991/-18.1352", {
    routes: {
      "/api/search/*": found(osm(1, "Atlantsolía", [-18.13523, 65.69913], "IS")),
      [FUEL]: answer,
    },
  });
  await click(button("Gas stations"));
  await waitFor(() =>
    expect($$(".category .fuel-price").map((el) => el.textContent)).toEqual(
      expect.arrayContaining([
        "Bensín 95 232.10 ISK Snapshot Dec 25, 6:30 PM",
        "Benzină standard 8.94 RON Dec 27, 9:05 AM",
      ]),
    ),
  );
  expect(requests.some((r) => r.url.includes(FUEL) && r.url.includes("currencies=1"))).toBe(true);
  expect(screen.queryByRole("button", { name: "Cheapest first" })).toBeNull();
  await click($$(".category .list-item").find((el) => el.textContent?.includes("Atlantsolía")));
  await waitFor(() => expect($(".fuel-info")?.textContent).toContain("300.90 ISK"));
  expect($(".fuel-info")?.textContent).toContain("Snapshot Dec 25");
  expect($(".fuel-info")?.textContent).not.toContain("€");
});
