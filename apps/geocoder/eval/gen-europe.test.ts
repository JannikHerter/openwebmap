import { describe, expect, it } from "vitest";
import { abbreviated, apart, inOrder, plainLatin } from "./gen-europe.ts";

describe("addresses as typed in Europe", () => {
  it("writes the parts in the country's order", () => {
    const parts = { s: "Downing Street", n: "10", z: "SW1A 2AA", c: "London" };
    expect(inOrder("n s, c z", parts)).toBe("10 Downing Street, London SW1A 2AA");
    expect(inOrder("n s, c, z", { ...parts, z: "" })).toBe("10 Downing Street, London");
    expect(inOrder("s n, z c", { ...parts, z: "" })).toBe("Downing Street 10, London");
  });

  it("drops the diacritics", () => {
    expect(plainLatin("Żółć Đorđe Søndergade Ħal ışık Þór Őr")).toBe(
      "Zolc Dorde Sondergade Hal isik Thor Or",
    );
  });

  it("abbreviates and takes street words off", () => {
    const rules = { postcodes: [], same: ["boulevard bd bld", "avenue ave"], glued: ["gade"] };
    expect(abbreviated("Boulevard Ney", rules)).toBe("bd. Ney");
    expect(abbreviated("Rue Haute", rules)).toBeUndefined();
    expect(apart("Vesterbrogade", rules)).toBe("Vesterbro gade");
    expect(apart("Bygade", rules)).toBeUndefined();
  });
});
