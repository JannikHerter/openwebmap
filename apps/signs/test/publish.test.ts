import { describe, expect, it } from "vitest";
import type { feature as photoFeature } from "../src/main.ts";
import { joinAnswers, publish, signCheck } from "../src/publish.ts";
import type { feature as registerFeature } from "../src/register.ts";

type PhotoFinding = ReturnType<typeof photoFeature>;
type RegisterFinding = ReturnType<typeof registerFeature>;

const evidence = {
  collection: "c0000000-0000-4000-8000-000000000000",
  picture: "a0000000-0000-4000-8000-000000000001",
  box: [100, 200, 140, 240] as [number, number, number, number],
  size: [4000, 3000] as [number, number],
  distance: 7,
};
const fromPhotos = (over: Partial<PhotoFinding["properties"]> = {}): PhotoFinding => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [6.1, 50.7] },
  properties: {
    way: 1,
    name: "Hauptstraße",
    map: 50,
    sign: 30,
    zone: false,
    code: "FR:B14[30]",
    facing: 200,
    photos: 12,
    runs: 2,
    first: "2025-01-02",
    last: "2026-08-26",
    evidence: [evidence],
    ...over,
  },
});
const fromRegister = (over: Partial<RegisterFinding["properties"]> = {}): RegisterFinding => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [4.1, 50.9] },
  properties: {
    way: 2,
    map: null,
    sign: 30,
    zone: true,
    code: "F4a",
    facing: 157,
    last: "2026-12-01",
    register: "x",
    ...over,
  },
});

describe("signCheck", () => {
  it("keeps what a person needs to decide, and turns the face into the way one drives", () => {
    expect(signCheck(fromPhotos())).toEqual({
      way: 1,
      name: "Hauptstraße",
      map: 50,
      sign: 30,
      lngLat: [6.1, 50.7],
      heading: 20,
      last: "2026-08-26",
      photos: 12,
      photo: {
        collection: evidence.collection,
        id: evidence.picture,
        box: evidence.box,
        size: evidence.size,
      },
    });
  });

  it("has no photo for a register's sign", () => {
    expect(signCheck(fromRegister())).toEqual({
      way: 2,
      map: null,
      sign: 30,
      zone: true,
      lngLat: [4.1, 50.9],
      heading: 337,
      last: "2026-12-01",
    });
  });
});

describe("joinAnswers", () => {
  it("counts yes and no; people who disagree leave it open", () => {
    const joined = joinAnswers([
      { "1 30": "right", "2 30": "wrong", "3 30": "unclear", "4 30": "right" },
      { "1 30": "right", "4 30": "wrong" },
      { "4 30": "right" },
    ]);
    expect(Object.fromEntries(joined)).toEqual({
      "1 30": "right",
      "2 30": "wrong",
      "4 30": "unclear",
    });
  });
});

describe("publish", () => {
  const answered = (answers: Parameters<typeof joinAnswers>[0][number]) =>
    publish([fromPhotos(), fromRegister()], joinAnswers([answers]), "2026-12-24").signs.map((s) => [
      s.way,
      s.confirmed,
    ]);

  it("marks what a person confirmed, and leaves out what they turned down", () => {
    expect(answered({ "1 30": "right", "2 30": "wrong" })).toEqual([[1, true]]);
    expect(answered({ "1 30": "unclear" })).toEqual([
      [1, undefined],
      [2, undefined],
    ]);
  });

  it("does not take an answer about another limit on the road", () => {
    expect(answered({ "1 50": "wrong" })).toHaveLength(2);
  });

  it("lists a road once when areas overlap, with its photo", () => {
    const { signs } = publish(
      [fromRegister({ way: 1 }), fromPhotos(), fromPhotos({ photos: 3 })],
      new Map(),
      "2026-12-24",
    );
    expect(signs.map((s) => s.photos)).toEqual([12]);
  });
});
