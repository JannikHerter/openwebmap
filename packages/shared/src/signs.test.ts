import { describe, expect, it } from "vitest";
import type { SignAnswered } from "./index.ts";
import { answerTo, photoSignId, type SignPlace, sameSign } from "./signs.ts";

const sign = (over: Partial<SignPlace> = {}): SignPlace => {
  const place = {
    way: 1,
    name: "Hauptstraße",
    sign: 30,
    lngLat: [6.1, 50.7],
    heading: 20,
    ...over,
  };
  return { id: photoSignId(place as SignPlace), ...place } as SignPlace;
};
/** Metres north, in degrees. */
const north = (m: number): [number, number] => [6.1, 50.7 + m / 111_195];

describe("sameSign", () => {
  it("finds a sign again that new photos place a little differently", () => {
    const later = sign({ lngLat: north(6), heading: 35 });
    expect(later.id).not.toBe(sign().id);
    expect(sameSign(sign(), later)).toBe(true);
    // the road was split in OSM since
    expect(sameSign(sign(), sign({ way: 2 }))).toBe(true);
  });

  it.each([
    ["for the other direction", { heading: 200 }],
    ["down the road", { lngLat: north(503) }],
    ["with another limit", { sign: 50 }],
    ["on another road", { way: 2, name: "Nebenstraße" }],
  ])("tells it from one %s", (_, over) => {
    expect(sameSign(sign(), sign(over as Partial<SignPlace>))).toBe(false);
  });

  it("believes a register's own ids", () => {
    const register = (id: string, over: Partial<SignPlace> = {}) => ({ ...sign(over), id });
    expect(sameSign(register("a"), register("a"))).toBe(true);
    expect(sameSign(register("a"), register("b"))).toBe(false);
    // the register moved it: the answer was about another place
    expect(sameSign(register("a"), register("a", { lngLat: north(100) }))).toBe(false);
    // the same sign, seen in photos too
    expect(sameSign(register("a"), sign({ lngLat: north(4) }))).toBe(true);
  });
});

describe("answerTo", () => {
  it("takes the last word about the sign itself", () => {
    const said = (answer: SignAnswered["answer"], over: Partial<SignPlace> = {}): SignAnswered => ({
      ...sign(over),
      answer,
      by: "photo",
      on: "2026-12-26",
    });
    const answers = [said("wrong"), said("right"), said("unclear", { heading: 200 })];
    expect(answerTo(sign(), answers)?.answer).toBe("right");
    expect(answerTo(sign({ lngLat: north(90) }), answers)).toBeUndefined();
  });
});
