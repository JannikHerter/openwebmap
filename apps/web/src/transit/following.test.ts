import { expect, test } from "vitest";
import { apart, knownStill } from "./following.ts";
import type { TransitItinerary, TransitLeg } from "./motis.ts";

const ride = (tripId: string, toStopId: string) =>
  ({
    kind: "transit",
    ride: { tripId, fromStopId: "A", departure: "", toStopId, arrival: "" },
  }) as unknown as TransitLeg;
const way = (id: string, ...legs: TransitLeg[]) => ({ id, legs }) as TransitItinerary;

test("to get off a train and to stay in it are two ways", () => {
  // (their first ids say only when they leave and with what)
  const [off, on] = apart([way("8:00|1", ride("1", "C")), way("8:00|1", ride("1", "D"))]);
  expect(off?.id).not.toBe(on?.id);
});

test("what is known of a way stays with it, also when they got off its first train", () => {
  const before = [way("a", ride("1", "C"), ride("2", "D")), way("b", ride("1", "D"))];
  const known = new Map([["a", "first"], ["b", "second"]]); // biome-ignore format: a row
  const later = [way("c", ride("1", "D")), way("d", ride("1", "C"), ride("2", "D"))];
  expect([...knownStill(before, known, later, false)]).toEqual([["c", "second"], ["d", "first"]]); // biome-ignore format: a row
  const out = [way("e", ride("2", "D")), way("f", ride("3", "D"))];
  expect([...knownStill(before, known, out, true)]).toEqual([["e", "first"]]);
});
