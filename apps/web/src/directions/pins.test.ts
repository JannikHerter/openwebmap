import { describe, expect, it } from "vitest";
import { parsePlaces, toGeoJSON } from "../lib/exchange.ts";
import { mergePins, pinName, pinOf, readPins, renamedPin } from "./pins.ts";

// (the same cases as in the Android app's PinsTest.kt)
const WORK = "dir=9.1%2C48.7%3B9.2%2C48.8&names=Home%7COffice&mode=transit";
const GYM = "dir=%3B9.3%2C48.9&names=%7CGym&mode=bicycle&bike=road";

describe("names of pinned trips", () => {
  it("are part of the pin, and the trip stays the same", () => {
    const named = renamedPin(WORK, "  My way \n to work & back ");
    expect(pinName(named)).toBe("My way to work & back");
    expect(pinOf([GYM, named], WORK)).toBe(named);
    expect(renamedPin(named, " ")).toBe(WORK);
    expect(pinName(WORK)).toBe("");
    expect(pinName(renamedPin(WORK, "x".repeat(100)))).toHaveLength(60);
  });

  it("the same trip written another way is the same pin", () => {
    // Android writes %20 for a space and orders the parameters its own way
    const web = "dir=1%2C2%3B3%2C4&names=A+b%7CC&mode=auto&avoid=tolls%2Cferries";
    const android = "dir=1%2C2%3B3%2C4&names=A%20b%7CC&avoid=tolls%2Cferries&mode=auto";
    expect(pinOf([web], android)).toBe(web);
    expect(pinOf([web], `${android}&eco=1`)).toBeUndefined();
  });
});

describe("pinned trips in a backup", () => {
  it("come back with their names, beside the places", () => {
    const places = [{ id: "n1", name: "Dom", lngLat: [6.95, 50.94] as [number, number] }];
    const pins = [renamedPin(WORK, "Zur Arbeit"), GYM];
    const file = toGeoJSON(places, pins);
    expect(readPins(file)).toEqual(pins);
    expect(parsePlaces(file).map((p) => p.name)).toEqual(["Dom"]);
  });

  it("an old backup has none", () => {
    expect(JSON.parse(toGeoJSON([]))).not.toHaveProperty("trips");
    expect(readPins(toGeoJSON([]))).toEqual([]);
    for (const other of ["", "null", "[]", "{", "<gpx></gpx>", '{"trips":"dir=1,2;3,4"}'])
      expect(readPins(other)).toEqual([]);
  });

  it("only trips are taken, without a day's times", () => {
    const trips = [
      `${WORK}&at=2026-12-26T08%3A00%3A00Z&arrive=1&after=1-2026&by=1-2026&title=Work`,
      "place=9.1,48.7&name=No+trip",
      "dir=9.1,48.7;&names=Home|",
      "dir=500,48.7;900,1",
      `${WORK}&names=${"x".repeat(4000)}`,
      7,
      null,
    ];
    expect(readPins(JSON.stringify({ trips }))).toEqual([renamedPin(WORK, "Work")]);
  });

  it("are added to those of the device, whose own names stay", () => {
    const mine = [renamedPin(WORK, "Work"), GYM];
    const theirs = [
      renamedPin(GYM, "Sport"),
      renamedPin(WORK, "Office"),
      "dir=1%2C2%3B3%2C4&mode=auto",
    ];
    expect(mergePins(mine, theirs)).toEqual({ pins: [mine[0], theirs[0], theirs[2]], changed: 2 });
    expect(mergePins(mine, mine)).toEqual({ pins: mine, changed: 0 });
    expect(mergePins([], [GYM, GYM]).pins).toEqual([GYM]);
  });
});
