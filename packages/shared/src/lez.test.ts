import { describe, expect, it } from "vitest";
import { fromNdw, fromOsm, lezActive } from "./lez.ts";

const square = {
  type: "Polygon",
  coordinates: [
    [
      [6.9, 50.9],
      [7.0, 50.9],
      [7.0, 51.0],
      [6.9, 50.9],
    ],
  ],
};

describe("low-emission zones", () => {
  it("reads German Umweltzonen from OSM (green sticker, all vehicles)", () => {
    const z = fromOsm({
      geometry: square,
      properties: {
        boundary: "low_emission_zone",
        name: "Umweltzone Köln",
        access: "green_sticker_germany",
      },
    });
    expect(z?.properties).toMatchObject({
      name: "Umweltzone Köln",
      vehicles: "all",
      sticker: "green",
    });
  });

  it("keeps Belgian LEZ, marks goods-only zones, drops Dutch and non-zone features", () => {
    expect(
      fromOsm({
        geometry: square,
        properties: {
          boundary: "low_emission_zone",
          name: "Lage-emissiezone Gent",
          "motor_vehicle:conditional": "no @ (fuel=diesel AND emissions<euro_5)",
          website: "https://stad.gent/nl/mobiliteit-openbare-werken/lage-emissiezone",
        },
      })?.properties,
    ).toMatchObject({
      vehicles: "all",
      url: "https://stad.gent/nl/mobiliteit-openbare-werken/lage-emissiezone",
    });
    expect(
      fromOsm({
        geometry: square,
        properties: { boundary: "low_emission_zone", name: "X", low_emission_zone: "hgv" },
      })?.properties.vehicles,
    ).toBe("goods");
    expect(
      fromOsm({
        geometry: square,
        properties: { boundary: "low_emission_zone", name: "Milieuzone Utrecht" },
      }),
    ).toBeUndefined();
    expect(
      fromOsm({ geometry: square, properties: { building: "yes", name: "Gebouw D" } }),
    ).toBeUndefined();
  });

  it("reads plain access tags: a lorry ban is for goods vehicles, unless cars are restricted too", () => {
    const vehicles = (tags: Record<string, string>) =>
      fromOsm({
        geometry: square,
        properties: { boundary: "low_emission_zone", name: "X", ...tags },
      })?.properties.vehicles;
    // "LKW-Fahrverbot Stuttgart"
    expect(vehicles({ hgv: "delivery" })).toBe("goods");
    expect(vehicles({ hgv: "no", motor_vehicle: "yes" })).toBe("goods");
    expect(vehicles({ hgv: "no", motor_vehicle: "permit" })).toBe("all");
    expect(vehicles({ hgv: "yes" })).toBe("all");
    expect(vehicles({})).toBe("all");
  });

  it("reads NDW zones with validity and open-ended dates", () => {
    const z = fromNdw({
      geometry: square,
      properties: {
        identification: "ZE Utrecht",
        zoneType: "ZERO_EMISSION_ZONE",
        validFrom: "2025-01-01T00:00:00Z",
        validTo: "2999-01-01T00:00:00Z",
        urlForInformation: "https://www.utrecht.nl/ze",
      },
    });
    expect(z?.properties).toMatchObject({
      kind: "zero_emission",
      vehicles: "goods",
      validFrom: "2025-01-01",
    });
    expect(z?.properties.validTo).toBeUndefined();
    expect(z && lezActive(z.properties, "2026-11-20")).toBe(true);
    expect(z && lezActive({ ...z.properties, validFrom: "2028-01-01" }, "2026-11-20")).toBe(false);
  });
});
