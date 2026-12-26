// @vitest-environment page
import type { ChargeLocation, ChargingResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { button, click, openApp, screen, waitFor } from "../test/app.tsx";

const AT = "/#map=16/52.3739/4.8951";
const JUST_NOW = () => new Date().toISOString();

const location = (
  rest: Pick<ChargeLocation, "source" | "connectors"> & Partial<ChargeLocation>,
): ChargeLocation => ({
  id: "1",
  lngLat: [4.8955, 52.3741],
  name: "Dam",
  operator: "Laadbedrijf",
  ...rest,
});

/** Opens the charging list where the feed has this station. */
async function openList(found: ChargeLocation) {
  const app = await openApp(AT, {
    routes: {
      "/api/places/v1/charging": {
        locations: [found],
        fetched: { [found.source]: JUST_NOW() },
      } satisfies ChargingResponse,
    },
  });
  await click(button("Charging"));
  await waitFor(() => expect(app.$(".category .list-item")).not.toBeNull());
  return app;
}

test("a station's live counts are in the list and on its card, with their publisher", async () => {
  const { $ } = await openList(
    location({
      source: "ndw",
      updated: JUST_NOW(),
      connectors: [
        { plug: "type2", powerKw: 11, dc: false, total: 3, available: 2 },
        { plug: "ccs", powerKw: 150, dc: true, total: 1, available: 0 },
      ],
    }),
  );
  await waitFor(() => expect($(".category .charging-badge")?.textContent).toBe("2 of 4 free"));
  expect($(".category .charging-source")?.textContent).toContain("Source: NDW (DOT-NL)");

  await click($(".category .list-item"));
  const card = await screen.findByRole("region", { name: "Charging points" });
  expect(card.textContent).toContain("11 kW2 of 3 free");
  expect(card.textContent).toContain("150 kW DCnone of 1 free");
  expect(card.textContent).toContain("Laadbedrijf");
  expect(card.textContent).toContain("Source: NDW (DOT-NL)");
  expect($(".charging-price")).toBeNull();
});

test("a station's price without a contract is on its card, with the operator as publisher", async () => {
  const { $ } = await openList(
    location({
      source: "ocpdb",
      publisher: "EnBW AG (CC BY 4.0)",
      connectors: [
        {
          plug: "ccs",
          powerKw: 300,
          dc: true,
          total: 2,
          available: 0,
          price: { currency: "EUR", kWh: 0.79 },
        },
      ],
    }),
  );
  await waitFor(() => expect($(".category .charging-badge")?.textContent).toBe("none of 2 free"));
  await click($(".category .list-item"));
  const card = await screen.findByRole("region", { name: "Charging points" });
  expect(card.textContent).toContain("Source: EnBW AG (CC BY 4.0), MobiData BW (OCPDB)");
  expect($(".charging-price")?.textContent).toMatch(/^Without a contract.*€0\.79\/kWh$/);
});

const PLUG = { plug: "ccs", powerKw: 150, dc: true, total: 2 } as const;

test("the operator's card payment, access and limited hours are on the card", async () => {
  // a Friday, 22:30 in Amsterdam
  const { $ } = await openApp("/?place=4.8955,52.3741&name=Lidl&cat=amenity=charging_station", {
    now: "2026-12-18T21:30Z",
    routes: {
      "/api/places/v1/charging": {
        locations: [
          location({
            source: "ndw",
            connectors: [PLUG],
            card: "yes",
            customers: true,
            hours: "Mo-Sa 07:00-21:00; Su 08:00-20:00",
          }),
        ],
        fetched: {},
      } satisfies ChargingResponse,
    },
  });
  await waitFor(() => expect($(".charging-info .oh-state")).not.toBeNull());
  const card = $(".charging-info") as HTMLElement;
  expect(card.textContent).toContain("Card payment possible, maybe only online");
  expect(card.textContent).toContain("For customers or visitors only.");
  expect(card.textContent).toMatch(/Closed · opens 7:00.AM/);
  expect(card.querySelector("summary")?.textContent).toBe("Hours given by the operator");
  expect(card.querySelector("tr.today")?.textContent).toMatch(/Fri7:00.AM–9:00.PM/);
});

test("OpenStreetMap's hours and access come before the operator's, unknown is never a no", async () => {
  const open = async (extra: Record<string, string>, own: Partial<ChargeLocation>) => {
    const app = await openApp(
      "/?place=4.8955,52.3741&name=Dam&osm=n7&cat=amenity=charging_station",
      {
        routes: {
          "/api/places/v1/charging": {
            locations: [location({ source: "ndw", connectors: [PLUG], ...own })],
            fetched: {},
          } satisfies ChargingResponse,
          "/api/search/api": {
            features: [
              {
                geometry: { coordinates: [4.8955, 52.3741] },
                properties: {
                  name: "Dam",
                  osm_type: "N",
                  osm_id: 7,
                  osm_key: "amenity",
                  osm_value: "charging_station",
                  extra,
                },
              },
            ],
          },
        },
      },
    );
    await waitFor(() => expect(app.$(".charging-info")).not.toBeNull());
    return app;
  };
  const own = { customers: true, hours: "Mo-Su 06:00-22:00", card: "reader" } as const;
  const { $ } = await open({ opening_hours: "Mo-Fr 08:00-18:00", access: "customers" }, own);
  // said once, at the top, with its source
  expect(await screen.findByText(/For customers or visitors only\./)).not.toBeNull();
  await waitFor(() => expect($(".charging-info")?.textContent).toContain("Bank cards accepted"));
  expect($(".charging-info")?.textContent).not.toContain("For customers");
  expect($(".charging-info .oh-state")).toBeNull();

  const silent = await open({}, {});
  expect(silent.$(".charging-info")?.textContent).not.toMatch(/card|customers|operator/i);
});

test("a feed without live state shows plugs and power, no counts", async () => {
  const { $ } = await openList(
    location({
      source: "ecomovement",
      connectors: [{ plug: "type2", powerKw: 22, dc: false, total: 2 }],
    }),
  );
  await waitFor(() =>
    expect($(".category .charging-source")?.textContent).toContain("Eco-Movement (CC BY 4.0)"),
  );
  expect($(".category .charging-badge")).toBeNull();
  await click($(".category .list-item"));
  // "Charge points", not the live "Charging points"
  const card = await screen.findByRole("region", { name: "Charge points" });
  expect(card.textContent).toContain("22 kW2 ×");
  expect(card.textContent).toContain("Eco-Movement (CC BY 4.0)");
});

test("the charging list filters by plug", async () => {
  const station = (id: number, name: string, extra: Record<string, string>) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [4.8951 + id / 10_000, 52.3739] },
    properties: {
      osm_type: "N",
      osm_id: id,
      osm_key: "amenity",
      osm_value: "charging_station",
      name,
      extra,
    },
  });
  const battery = { batteryKwh: 7, maxKw: 0, plugs: ["type2"], heightM: 4, weightT: 18 };
  const { $$ } = await openApp(AT, {
    stored: {
      vehicles: [
        { id: "v1", name: "Twizy", kind: "car", fuel: "electric", rangeKm: 80, ...battery },
      ],
      "route-options": { ownVehicle: "v1", evRangeKm: 80, evBatteryKwh: 7, evPlugs: ["type2"] },
    },
    routes: {
      "/api/search/reverse": {
        type: "FeatureCollection",
        features: [
          station(1, "Fast CCS", {
            "socket:type2_combo": "2",
            "socket:type2_combo:output": "150 kW",
          }),
          station(2, "Slow AC", { "socket:type2": "2", "socket:type2:output": "11 kW" }),
        ],
      },
    },
  });
  await click(button("Charging"));
  const names = () => $$(".place-list .result-name").map((el) => el.textContent);
  await waitFor(() => expect(names()).toEqual(["Fast CCS", "Slow AC"]));
  await click(button("CCS"));
  expect(names()).toEqual(["Fast CCS"]);
  await click(button("CCS"));
  expect(names()).toEqual(["Fast CCS", "Slow AC"]);
  // one's own electric car, the chosen vehicle
  await click(button("Fits Twizy"));
  expect(names()).toEqual(["Slow AC"]);
  await click(button("Fits Twizy"));
  expect(names()).toEqual(["Fast CCS", "Slow AC"]);
});
