import { expect, test } from "vitest";
import { apart, holdPlatforms, knownStill } from "./following.ts";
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

test("who was sent to another platform stays there while the live data is gone", () => {
  type At = { track: string; trackChanged?: boolean; realTime?: boolean };
  const leg = ({ track, trackChanged = false, realTime = false }: At) =>
    ({ ...ride("1", "C"), realTime, from: { track, trackChanged } }) as unknown as TransitLeg;
  const answer = (at: At) => ({ rides: [leg(at)], plan: { itineraries: [way("a", leg(at))] } });
  /** The platforms after these answers, of the trip itself and of a way with the same train. */
  const after = (first: At, ...then: At[]) => {
    let shown = way("own", leg(first));
    let last = answer(first);
    for (const at of then) {
      last = holdPlatforms(answer(at), shown, last.plan.itineraries);
      shown = way("own", ...last.rides);
    }
    return [last.rides[0], last.plan.itineraries[0]?.legs[0]].map((l) => l?.from.track);
  };
  const moved = { track: "99", trackChanged: true };
  const gap = { track: "7" };
  expect(after({ ...moved, realTime: true }, gap, gap)).toEqual(["99", "99"]);
  // also when that was known before they followed it
  expect(after(moved, gap)).toEqual(["99", "99"]);
  expect(after(gap, gap)).toEqual(["7", "7"]);
  // but not when it is moved once more, or back
  expect(after(moved, { track: "5", trackChanged: true })).toEqual(["5", "5"]);
  expect(after(moved, gap, { ...gap, realTime: true }, gap)).toEqual(["7", "7"]);
  // (their own train goes before what a plan of a moment before said of it)
  const own = way("own", leg({ ...gap, realTime: true }));
  expect(holdPlatforms(answer(gap), own, [way("a", leg(moved))]).rides[0]?.from.track).toBe("7");
});
