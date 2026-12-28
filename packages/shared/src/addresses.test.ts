import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addressOrder, streetLine, townLine } from "./addresses.ts";

const line = (cc: string, street: string, hn: string, pc: string, city: string) =>
  `${streetLine(cc, street, hn)}, ${townLine(cc, pc, city)}`;

describe("address order", () => {
  it("writes addresses as each country does", () => {
    expect(line("fr", "rue de la Paix", "12", "75002", "Paris")).toBe(
      "12 rue de la Paix, 75002 Paris",
    );
    expect(line("es", "Calle Mayor", "1", "28013", "Madrid")).toBe("Calle Mayor 1, 28013 Madrid");
    expect(line("GB", "Downing Street", "10", "SW1A 2AA", "London")).toBe(
      "10 Downing Street, London SW1A 2AA",
    );
    expect(line("ie", "Grafton Street", "1", "D02 X285", "Dublin")).toBe(
      "1 Grafton Street, Dublin, D02 X285",
    );
    expect(line("lv", "Brīvības iela", "1", "LV-1050", "Rīga")).toBe(
      "Brīvības iela 1, Rīga, LV-1050",
    );
    expect(line("de", "Hauptstraße", "5", "10115", "Berlin")).toBe("Hauptstraße 5, 10115 Berlin");
  });

  it("leaves out what is missing", () => {
    expect(streetLine("fr", "rue de la Paix")).toBe("rue de la Paix");
    expect(townLine("ie", undefined, "Cork")).toBe("Cork");
    expect(townLine("gb", "SW1A 2AA")).toBe("SW1A 2AA");
    expect(streetLine(undefined, "Dam", "1")).toBe("Dam 1");
  });

  it("knows the same orders as the geocoder's table", () => {
    const table = JSON.parse(
      readFileSync(
        new URL("../../../engine/crates/owm-search/src/countries.json", import.meta.url),
        "utf8",
      ),
    ) as Record<string, { address?: string }>;
    expect(Object.keys(table).length).toBeGreaterThan(50);
    for (const [cc, row] of Object.entries(table))
      expect(addressOrder(cc), cc).toBe(row.address ?? "s n, z c");
  });
});
