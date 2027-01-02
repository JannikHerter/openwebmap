import { describe, expect, it } from "vitest";
import { closedFerries } from "../closed-ferries.ts";

type Point = [number, number];
const ferry = (id: number, ...coordinates: Point[]) => ({
  properties: { "@id": id },
  geometry: { type: "LineString", coordinates },
});
const tasucu: Point = [33.89, 36.31];
const kyrenia: Point = [33.33, 35.34];
const piraeus: Point = [23.64, 37.94];
const limassol: Point = [33.02, 34.66];
const cesme: Point = [26.3, 38.32];
const chios: Point = [26.14, 38.37];
const highSeas: Point = [33.6, 35.8];

describe("closedFerries", () => {
  const ferries = [
    ferry(1, tasucu, highSeas, kyrenia),
    ferry(2, kyrenia, tasucu),
    ferry(3, piraeus, limassol),
    ferry(4, cesme, chios),
  ];

  it("finds the lines between the two countries, in both directions", () => {
    expect(closedFerries(ferries, ["cy-tr"])).toEqual([1, 2]);
    expect(closedFerries(ferries, ["tr-cy"])).toEqual([1, 2]);
    expect(closedFerries(ferries, ["cy-tr", "gr-tr"])).toEqual([1, 2, 4]);
  });

  it("takes pieces that meet on the high seas as one line", () => {
    const pieces = [ferry(1, tasucu, highSeas), ferry(2, kyrenia, highSeas), ...ferries.slice(2)];
    expect(closedFerries(pieces, ["cy-tr"])).toEqual([1, 2]);
  });

  it("names a line once that is in both countries' extracts", () => {
    expect(closedFerries([...ferries, ...ferries], ["cy-tr"])).toEqual([1, 2]);
  });

  it("leaves a line within one country alone", () => {
    expect(closedFerries([ferry(1, kyrenia, limassol)], ["cy-tr"])).toEqual([]);
  });
});
