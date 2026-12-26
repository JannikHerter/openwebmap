import type { SignAnswer, SignAnswers, SignCheck } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import type { feature as photoFeature } from "../src/main.ts";
import { publish, signCheck, verdict } from "../src/publish.ts";
import type { feature as registerFeature } from "../src/register.ts";

type PhotoFinding = ReturnType<typeof photoFeature>;
type RegisterFinding = ReturnType<typeof registerFeature>;

const evidence = {
  collection: "c0000000-0000-4000-8000-000000000000",
  picture: "a0000000-0000-4000-8000-000000000001",
  box: [100, 200, 140, 240] as [number, number, number, number],
  size: [4000, 3000] as [number, number],
  taken: "2026-08-26",
  credit: "Test Author · CC-BY-SA-4.0",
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
    road: [
      [6.1, 50.7],
      [6.1001, 50.7001],
    ],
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
    road: [[4.1, 50.9]],
    code: "F4a",
    facing: 157,
    last: "2026-12-01",
    register: "x",
    ...over,
  },
});

describe("signCheck", () => {
  it("keeps what a person needs to decide, and turns the face into the way one drives", () => {
    expect(signCheck(fromPhotos({ edited: "2026-09-01" }))).toEqual({
      id: "30@50.70000,6.10000/20",
      way: 1,
      name: "Hauptstraße",
      map: 50,
      sign: 30,
      lngLat: [6.1, 50.7],
      heading: 20,
      road: "_jmtH_lfd@SS",
      last: "2026-08-26",
      edited: "2026-09-01",
      photos: 12,
      photo: {
        collection: evidence.collection,
        id: evidence.picture,
        box: evidence.box,
        size: evidence.size,
        taken: "2026-08-26",
      },
    });
  });

  it("keeps a register's own id, and has no photo for its sign", () => {
    expect(signCheck(fromRegister())).toEqual({
      id: "x",
      way: 2,
      map: null,
      sign: 30,
      zone: true,
      lngLat: [4.1, 50.9],
      heading: 337,
      road: "_ltuH_x_X",
      last: "2026-12-01",
    });
  });
});

const [photo, register] = [signCheck(fromPhotos()), signCheck(fromRegister())];
/** What a person said about signs. */
const file = (person: string, ...said: Array<[SignCheck, SignAnswer, string?]>): SignAnswers => ({
  person,
  answers: said.map(([{ id, way, name, sign, lngLat, heading }, answer, on = "2026-12-26"]) => ({
    ...{ id, way, name, sign, lngLat, heading, answer, on },
    by: "photo",
  })),
});

describe("verdict", () => {
  it("needs two people who agree, and nobody who disagrees", () => {
    const say = (...answers: SignAnswer[]) =>
      verdict(
        photo,
        answers.map((a, i) => file(`person ${i}`, [photo, a])),
      );
    expect(say("right")).toBeUndefined();
    expect(say("wrong")).toBeUndefined();
    expect(say("right", "right")).toBe("right");
    expect(say("wrong", "unclear", "wrong")).toBe("wrong");
    expect(say("right", "right", "wrong")).toBeUndefined();
  });

  it("counts a person once, however often they save their answers: the last word", () => {
    expect(
      verdict(photo, [file("a", [photo, "right"]), file("a", [photo, "right"])]),
    ).toBeUndefined();
    const changed = file("a", [photo, "right", "2026-12-28"]);
    const before = file("a", [photo, "wrong", "2026-12-26"]);
    expect(verdict(photo, [changed, before, file("b", [photo, "right"])])).toBe("right");
  });

  it("does not take an answer about the sign across the road", () => {
    const across = { ...photo, id: "other", heading: 200 };
    const files = [file("a", [across, "wrong"]), file("b", [across, "wrong"])];
    expect(verdict(photo, files)).toBeUndefined();
  });
});

describe("publish", () => {
  const list = (...features: Array<PhotoFinding | RegisterFinding>) => ({
    sources: ["OSM"],
    features,
  });

  it("marks what two people confirmed, and leaves out what two turned down", () => {
    const said = (person: string) => file(person, [photo, "right"], [register, "wrong"]);
    const signs = (...files: SignAnswers[]) =>
      publish([list(fromPhotos(), fromRegister())], files, "2026-12-26").signs.map((s) => [
        s.way,
        s.confirmed,
      ]);
    expect(signs(said("a"))).toEqual([
      [1, undefined],
      [2, undefined],
    ]);
    expect(signs(said("a"), said("b"))).toEqual([[1, true]]);
  });

  it("lists a road once when areas overlap, with its photo", () => {
    const { signs } = publish(
      [list(fromRegister({ way: 1 })), list(fromPhotos(), fromPhotos({ photos: 3 }))],
      [],
      "2026-12-24",
    );
    expect(signs.map((s) => s.photos)).toEqual([12]);
  });

  it("names the licence, and everybody the lists are from, once", () => {
    const { license, sources, photographers } = publish(
      [
        { ...list(), sources: ["OSM", "Photos"], photographers: ["b", "a"] },
        { ...list(), sources: ["OSM", "Register"] },
        { ...list(), sources: ["OSM", "Photos"], photographers: ["a"] },
      ],
      [],
      "2026-12-26",
    );
    expect(license).toBe("ODbL 1.0");
    expect(sources).toEqual(["OSM", "Photos", "Register"]);
    expect(photographers).toEqual(["a", "b"]);
  });
});
