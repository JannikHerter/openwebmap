import { describe, expect, it } from "vitest";
import type { SignAnswered } from "./index.ts";
import { answersTo, type SignPlace, sameSign, signId } from "./signs.ts";

const sign = (over: Partial<SignPlace> = {}): SignPlace => {
  const place = {
    way: 1,
    name: "Hauptstraße",
    sign: 30,
    lngLat: [6.1, 50.7],
    heading: 20,
    ...over,
  };
  return { id: signId(place as SignPlace), ...place } as SignPlace;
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
    const register = (id: string, over: Partial<SignPlace> = {}) => {
      const place = sign(over);
      return { ...place, id: signId(place, id) };
    };
    expect(sameSign(register("a"), register("a"))).toBe(true);
    expect(sameSign(register("a"), register("b"))).toBe(false);
    // the road was split in OSM since
    expect(sameSign(register("a"), register("a", { way: 2 }))).toBe(true);
    // the register moved it: the answer was about another place
    expect(sameSign(register("a"), register("a", { lngLat: north(100) }))).toBe(false);
    // one placed from photos beside it is another question
    expect(sameSign(register("a"), sign({ lngLat: north(4) }))).toBe(false);
  });
});

describe("answersTo", () => {
  const said = (about: SignPlace, answer: SignAnswered["answer"]): SignAnswered => ({
    ...about,
    answer,
    by: "photo",
    on: "2026-12-26",
  });
  const drawn = (signs: SignPlace[], answers: SignAnswered[]) =>
    [...answersTo(signs, answers)].map(([id, { answer }]) => [id, answer]);

  it("takes the last word about the sign itself", () => {
    const across = sign({ heading: 200 });
    const answers = [said(sign(), "wrong"), said(sign(), "right"), said(across, "unclear")];
    expect(drawn([sign()], answers)).toEqual([[sign().id, "right"]]);
    expect(drawn([sign({ lngLat: north(90) })], answers)).toEqual([]);
  });

  it("gives an answer to one sign: its own, or the only one it can be", () => {
    // 9 m apart on two ways of the street
    const [one, two] = [sign(), sign({ way: 2, lngLat: north(9) })];
    expect(drawn([two, one], [said(one, "right")])).toEqual([[one.id, "right"]]);
    // an older answer from between the two: nobody knows which
    const older = said(sign({ lngLat: north(5) }), "right");
    expect(drawn([two, one], [older])).toEqual([]);
    expect(drawn([one], [older])).toEqual([[one.id, "right"]]);
    // only one of them is left: what was said about the other doesn't replace its own answer
    expect(drawn([one], [said(one, "wrong"), said(two, "right")])).toEqual([[one.id, "wrong"]]);
  });
});
