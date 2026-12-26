import { describe, expect, it } from "vitest";
import { type Named, nameTrains } from "../src/names.ts";

const named = (mode: string, displayName: string | undefined, tripShortName?: string) => {
  const row = { mode, displayName, tripShortName };
  nameTrains([row]);
  return row.displayName;
};

describe("nameTrains", () => {
  it("names SNCF's long-distance trains by their number", () => {
    expect(named("HIGHSPEED_RAIL", "601A", "6607")).toBe("TGV 6607");
    expect(named("LONG_DISTANCE", "180A", "004663")).toBe("IC 4663");
    expect(named("LONG_DISTANCE", "IC190A", "4302")).toBe("IC 4302"); // Switzerland's file
    expect(named("NIGHT_RAIL", "410B", "3731")).toBe("IC 3731");
    expect(named("NIGHT_RAIL", "INCONNU", "5741")).toBe("IC 5741");
  });

  it("says ICE and Ouigo where SNCF's stop ids do", () => {
    const train = { mode: "HIGHSPEED_RAIL", displayName: "001A", tripShortName: "9551" };
    const at = (product: string) => ({ stopId: `fr-sncf_StopPoint:OCE${product}-87113001` });
    const rows = [
      { ...train, from: at("ICE") },
      { ...train, place: at("OUIGO") },
      { ...train, mode: "LONG_DISTANCE", place: at("Train") },
      { ...train, place: at("TGV INOUI") },
      { ...train, place: at("Lyria") },
    ];
    nameTrains(rows);
    expect(rows.map((r) => r.displayName)).toEqual([
      "ICE 9551",
      "OUIGO 9551",
      "OUIGO 9551",
      "TGV 9551",
      "TGV 9551",
    ]);
  });

  it("names a train by its operator where its line is its number", () => {
    const train = { mode: "HIGHSPEED_RAIL", displayName: "385", agencyName: "SJ" };
    const rows: Named[] = [
      { ...train },
      { ...train, mode: "LONG_DISTANCE", agencyName: "Öresundståg", displayName: "1033" },
      { ...train, mode: "REGIONAL_RAIL" }, // a line for all we know
      { ...train, mode: "NIGHT_RAIL", displayName: "94" }, // Stockholm to Narvik
      { ...train, displayName: "43", tripShortName: "000104" }, // DELFI's lines: "ICE 104" in the apps
      { ...train, tripShortName: "000104" },
      { ...train, agencyName: undefined },
    ];
    nameTrains(rows);
    expect(rows.map((r) => [r.displayName, r.tripShortName])).toEqual([
      ["SJ 385", "385"],
      ["Öresundståg 1033", "1033"],
      ["385", undefined],
      ["SJ 94", "94"],
      ["43", "000104"],
      ["385", "000104"],
      ["385", undefined],
    ]);
  });

  it("leaves every other name as it is", () => {
    for (const [mode, name, number] of [
      ["REGIONAL_RAIL", "K200", "96207"], // the region's name for the line
      ["REGIONAL_RAIL", "601A", "6607"],
      ["BUS", "101A", "5802"],
      ["COACH", "INCONNU", "60417"],
      ["HIGHSPEED_RAIL", "601A", ""], // no number to show
      ["HIGHSPEED_RAIL", "601A", "A12"],
      ["HIGHSPEED_RAIL", "43", "000104"], // DELFI's: the apps show "ICE 104"
      ["HIGHSPEED_RAIL", "Trenitalia", "9281"],
      ["LONG_DISTANCE", "IC21", "663"],
      ["HIGHSPEED_RAIL", undefined, "6607"],
    ] as const)
      expect(named(mode, name, number)).toBe(name);
  });
});
