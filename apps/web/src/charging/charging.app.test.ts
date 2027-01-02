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

  await click(button("CCS"));
  expect($(".category .charging-badge.busy")?.textContent).toBe("none of 1 free");
  await click(button("Fast (50 kW+)"));
  expect($(".category .charging-badge")?.textContent).toBe("none of 1 free");
  await click(button("CCS"));
  expect($(".category .charging-badge")?.textContent).toBe("none of 1 free");
  await click(button("Fast (50 kW+)"));
  expect($(".category .charging-badge")?.textContent).toBe("2 of 4 free");
  await click(button("Type 2"));
  expect($(".category .charging-badge")?.textContent).toBe("2 of 3 free");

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

test.each([
  ["ecomovement", "Eco-Movement (CC BY 4.0)"],
  ["indigo", "INDIGO Group (ODbL 1.0), modified"],
] as const)("%s shows plugs, power and credit without live counts", async (source, credit) => {
  const { $ } = await openList(
    location({
      source,
      connectors: [{ plug: "type2", powerKw: 22, dc: false, total: 2 }],
    }),
  );
  await waitFor(() => expect($(".category .charging-source")?.textContent).toContain(credit));
  expect($(".category .charging-badge")).toBeNull();
  await click($(".category .list-item"));
  // "Charge points", not the live "Charging points"
  const card = await screen.findByRole("region", { name: "Charge points" });
  expect(card.textContent).toContain("22 kW2 ×");
  expect(card.textContent).toContain(credit);
  if (source === "indigo") {
    expect(card.querySelector('a[href$="charging.md#indigo"]')?.textContent).toBe("INDIGO Group");
    expect(card.querySelector('a[href$="/odbl/1-0/"]')?.textContent).toBe("ODbL 1.0");
  }
});

test("Fast requires a fast connector for one of the selected plugs", async () => {
  const { $ } = await openList(
    location({
      source: "ocpdb",
      connectors: [
        { plug: "type2", powerKw: 22, dc: false, total: 3 },
        { plug: "ccs", powerKw: 50, dc: true, total: 1 },
      ],
    }),
  );
  await click(button("Type 2"));
  expect($(".category .list-item")).not.toBeNull();
  await click(button("Fast (50 kW+)"));
  expect($(".category .list-item")).toBeNull();
  await click(button("CCS"));
  expect($(".category .list-item")).not.toBeNull();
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

test("the list and card credit both the national register and Hamburg's live reports", async () => {
  const { $ } = await openList(
    location({
      source: "hamburg",
      updated: JUST_NOW(),
      connectors: [{ plug: "type2", powerKw: 22, dc: false, total: 2, available: 1 }],
    }),
  );
  await waitFor(() => expect($(".charging-source")?.textContent).toContain("Bundesnetzagentur"));
  expect($(".charging-source")?.textContent).toContain("Freie und Hansestadt Hamburg");
  await click($(".category .list-item"));
  const card = await screen.findByRole("region", { name: "Charging points" });
  expect(card.textContent).toContain("1 of 2 free");
  expect(
    card.querySelector(
      'a[href="https://suche.transparenz.hamburg.de/dataset/elektro-ladestandorte-hamburg40"]',
    )?.textContent,
  ).toBe("Elektro Ladestandorte Hamburg");
  expect(card.querySelector('a[href="https://www.govdata.de/dl-de/by-2-0"]')?.textContent).toBe(
    "dl-de/by-2-0",
  );
});
