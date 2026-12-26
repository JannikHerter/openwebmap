import type { SignAnswer, SignAnswersFile, SignCheck } from "@openwebmap/shared";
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
      id: "30@50.70000,6.10000/20#1",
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
      id: "30/x#2",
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
/** What a person said about signs, saved at `saved`. */
const file = (
  person: string,
  said: Array<[SignCheck, SignAnswer]>,
  saved = "2026-12-26T10:00:00.000Z",
): SignAnswersFile => ({
  person,
  saved,
  answers: said.map(([{ id, way, name, sign, lngLat, heading }, answer]) => ({
    ...{ id, way, name, sign, lngLat, heading, answer, on: "2026-12-26" },
    by: "photo",
  })),
});

describe("verdict", () => {
  it("needs two people who agree, and nobody who disagrees", () => {
    expect(verdict(["right"])).toBeUndefined();
    expect(verdict(["wrong", undefined])).toBeUndefined();
    expect(verdict(["right", undefined, "right"])).toBe("right");
    expect(verdict(["wrong", "unclear", "wrong"])).toBe("wrong");
    expect(verdict(["right", "right", "wrong"])).toBeUndefined();
  });
});

describe("publish", () => {
  const list = (...features: Array<PhotoFinding | RegisterFinding>) => ({
    sources: ["OSM"],
    features,
  });

  const signs = (files: SignAnswersFile[], ...features: Array<PhotoFinding | RegisterFinding>) =>
    publish([list(...features)], files, "2026-12-26").signs.map((s) => [
      s.way,
      s.confirmed ? "confirmed" : s.refused ? "refused" : "open",
    ]);

  it("marks what two people confirmed, and what two turned down", () => {
    const said = (person: string) =>
      file(person, [
        [photo, "right"],
        [register, "wrong"],
      ]);
    const both = [fromPhotos(), fromRegister()];
    expect(signs([said("a")], ...both)).toEqual([
      [1, "open"],
      [2, "open"],
    ]);
    expect(signs([said("a"), said("b")], ...both)).toEqual([
      [1, "confirmed"],
      [2, "refused"],
    ]);
  });

  it("takes only a person's newest file, in whatever order they come", () => {
    const yes = file("a", [[photo, "right"]]);
    const no = file("a", [[photo, "wrong"]], "2026-12-26T18:00:00.000Z");
    const takenBack = file("a", [], "2026-12-26T18:00:00.000Z");
    const other = file("b", [[photo, "right"]]);
    expect(signs([yes, yes], fromPhotos())).toEqual([[1, "open"]]);
    expect(signs([yes, other], fromPhotos())).toEqual([[1, "confirmed"]]);
    for (const later of [no, takenBack]) {
      expect(signs([yes, later, other], fromPhotos())).toEqual([[1, "open"]]);
      expect(signs([later, other, yes], fromPhotos())).toEqual([[1, "open"]]);
    }
  });

  it("confirms the sign people looked at, not one like it 9 m on", () => {
    const beside = fromRegister({ name: "Hauptstraße", facing: 200, zone: false });
    beside.geometry.coordinates = [6.1, 50.7 + 9 / 111_195];
    const files = ["a", "b"].map((person) => file(person, [[photo, "right"]]));
    expect(signs(files, fromPhotos(), beside)).toEqual([
      [1, "confirmed"],
      [2, "open"],
    ]);
  });

  it("keeps answers with their road when lists put one sign on two", () => {
    const pairs = [
      [fromPhotos(), fromPhotos({ way: 7 })],
      [fromRegister({ name: "Ringlaan" }), fromRegister({ name: "Ringlaan", way: 7 })],
      // an older copy of the register, with another limit
      [fromRegister({ way: 7 }), fromRegister({ way: 7, sign: 50 })],
    ] as const;
    for (const [asked, other] of pairs) {
      const { way } = asked.properties;
      const files = ["a", "b"].map((person) => file(person, [[signCheck(asked), "right"]]));
      expect(signs(files, other, asked)).toEqual([
        [7, "open"],
        [way, "confirmed"],
      ]);
      expect(signs(files, asked, other)).toEqual([
        [way, "confirmed"],
        [7, "open"],
      ]);
    }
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
