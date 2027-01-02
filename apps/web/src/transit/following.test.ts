import { expect, test } from "vitest";
import { apart, holdPlatforms, isOpen, knownStill, overAt } from "./following.ts";
import type { TransitItinerary, TransitLeg, TripChances } from "./motis.ts";

const ride = (tripId: string, toStopId: string) =>
  ({
    ...{ kind: "transit", start: 0, end: 0 },
    ride: { tripId, fromStopId: "A", departure: "", toStopId, arrival: "" },
  }) as unknown as TransitLeg;
const way = (id: string, ...legs: TransitLeg[]) => ({ id, legs, end: 0 }) as TransitItinerary;

test("to get off a train and to stay in it are two ways", () => {
  // (their first ids say only when they leave and with what)
  const [off, on] = apart([way("8:00|1", ride("1", "C")), way("8:00|1", ride("1", "D"))]);
  expect(off?.id).not.toBe(on?.id);
});

/** Ways, the first of them what is left of their trip, and what is known of each. */
const ofThem = (...ways: TransitItinerary[]) => ({ ways, own: true });
const known = (its: Record<string, TripChances>) => new Map(Object.entries(its));

test("what is known of a way stays with it, also when they got off its first train", () => {
  const before = ofThem(way("a", ride("1", "C"), ride("2", "D")), way("b", ride("1", "D")));
  const its = known({ a: { recommended: true }, b: { recommended: false } });
  const later = ofThem(way("c", ride("1", "D")), way("d", ride("1", "C"), ride("2", "D")));
  expect([...knownStill(before, its, later, false)]).toMatchObject([
    ["c", { recommended: false }],
    ["d", { recommended: true }],
  ]);
  const out = { ways: [way("e", ride("2", "D")), way("f", ride("3", "D"))], own: false };
  expect([...knownStill(before, its, out, true)]).toMatchObject([["e", { recommended: true }]]);
});

const MIN = 60_000;
const endingAt = (id: string, end: number) => ({
  ...way(id, { ...ride(id, "D"), start: 0, end: end * MIN }),
  end: end * MIN,
});

test("how sure an arrival is goes with its times, and a suggestion when its way loses", () => {
  const at = endingAt;
  const chances = { likely: 0, sure: 0, guessed: false };
  const its = known({ own: { chances }, other: { chances, recommended: true } });
  const after = (own: number, other: number) => {
    const before = ofThem(at("own", 60), at("other", 50));
    const found = knownStill(before, its, ofThem(at("own", own), at("other", other)), false);
    return ["own", "other"].map((id) => [!!found.get(id)?.chances, !!found.get(id)?.recommended]);
  };
  expect(after(60, 50)).toEqual([[true, false], [true, true]]); // biome-ignore format: a row
  // their trip gets later: that way is only better
  expect(after(65, 50)).toEqual([[false, false], [true, true]]); // biome-ignore format: a row
  // (a minute or two says little)
  expect(after(60, 52)).toEqual([[true, false], [false, true]]); // biome-ignore format: a row
  expect(after(60, 53)).toEqual([[true, false], [false, false]]); // biome-ignore format: a row
  expect(after(70, 60)).toEqual([[false, false], [false, true]]); // biome-ignore format: a row
});

test("a suggestion doesn't last when its way loses a minute with each answer", () => {
  let [before, its] = [ofThem(endingAt("own", 60), endingAt("other", 50)), known({ other: { recommended: true } })]; // biome-ignore format: a row
  const still = [51, 52, 53, 54].map((end) => {
    const next = ofThem(endingAt("own", 60), endingAt("other", end));
    its = knownStill(before, its, next, false);
    before = next;
    return its.get("other")?.recommended;
  });
  expect(still).toEqual([true, true, false, false]);
});

test("how sure an arrival is goes when only the walk at the end takes longer", () => {
  const chances = { likely: 0, sure: 0, guessed: false };
  const longer = { ...endingAt("own", 60), end: 61 * MIN };
  const found = knownStill(ofThem(endingAt("own", 60)), known({ own: { chances } }), ofThem(longer), false); // biome-ignore format: a row
  expect(found.get("own")?.chances).toBeUndefined();
});

test("a trip is over when the last of its trains is there, also one before", () => {
  const legs = [{ end: 100 }, { end: 60 }] as TransitLeg[];
  expect(overAt({ ...way("a", ...legs), end: 60 })).toBe(100);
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

test("a way is open until one has to set off for it, not until its vehicle leaves", () => {
  const at = (min: number, aboard = false) => {
    const bus = { ...ride("1", "D"), start: 20 * MIN, end: 30 * MIN };
    const walk = { kind: "walk", start: 10 * MIN, end: 20 * MIN } as TransitLeg;
    const it = { ...way("a", ...(aboard ? [bus] : [walk, bus])), start: 10 * MIN, end: 30 * MIN };
    return isOpen(it, { aboard, stranded: false, now: min * MIN });
  };
  // (a minute for the clocks)
  expect([at(9), at(10), at(11), at(19)]).toEqual([true, true, false, false]);
  // in it already: until where one gets off
  expect([at(25, true), at(31, true)]).toEqual([true, false]);
});
