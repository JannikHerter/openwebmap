import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bordeauxReading,
  coveredSpeeds,
  createBordeauxFlowSource,
  createRennesFlowSource,
  parseCityFlow,
  rennesReading,
  strasbourgReading,
} from "../src/sources/french-cities-flow.ts";
import type { SourceContext } from "../src/sources/types.ts";
import type { LocatedEdge, MatchedEdge } from "../src/valhalla.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const load = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const bordeaux = load("bordeaux-flow.json");
const rennes = load("rennes-flow.json");
const strasbourg = load("strasbourg-flow.json");
const NOW = "2026-12-23T12:21:00Z";

afterEach(() => vi.unstubAllGlobals());

describe("city traffic states", () => {
  it("reads Bordeaux's states, without unknown and stopped sensors", () => {
    const s = parseCityFlow(bordeaux, bordeauxReading, "bordeaux-flow", "gid", Date.parse(NOW));
    expect(s.map((x) => [x.id, x.state])).toEqual([
      ["bordeaux-flow:2153", "fliessend"],
      ["bordeaux-flow:2188", "dicht"],
      ["bordeaux-flow:2428", "zäh"],
    ]);
    expect(s[0]?.measuredAt).toBe("2026-12-23T12:15:49.000Z");
  });

  it("reads Rennes' speeds, and slow ones only from two cars on", () => {
    const parse = (json: unknown) =>
      parseCityFlow(
        json,
        rennesReading,
        "rennes-flow",
        "predefinedlocationreference",
        Date.parse(NOW),
      ).map((x) => [x.id, x.state, x.speedKph]);
    expect(parse(rennes)).toEqual([
      ["rennes-flow:10273_D", "fliessend", 82],
      ["rennes-flow:1601768", "dicht", 24],
      // 12 of 70 km/h
      ["rennes-flow:11654", "gestaut", 12],
    ]);
    const alone = structuredClone(rennes);
    for (const f of alone.features) f.properties.vehicleprobemeasurement = 1;
    expect(parse(alone)).toEqual([["rennes-flow:10273_D", "fliessend", 82]]);
  });

  it("reads Strasbourg's states, without detectors that send nothing or hang", () => {
    const parse = (json: unknown) =>
      parseCityFlow(
        json,
        strasbourgReading,
        "strasbourg-flow",
        "ident",
        Date.parse("2026-12-23T22:02:00Z"),
      ).map((x) => [x.id, x.state]);
    expect(parse(strasbourg)).toEqual([
      ["strasbourg-flow:18", "fliessend"],
      ["strasbourg-flow:14", "dicht"],
      ["strasbourg-flow:347", "zäh"],
      // 17: "dense" with the rate -1; 1133: saturated without a vehicle; two cycle paths; no line
    ]);
    const quiet = structuredClone(strasbourg);
    for (const f of quiet.features) f.properties.debitlisse = 0;
    expect(parse(quiet)).toEqual([["strasbourg-flow:18", "fliessend"]]); // an empty street
  });
});

describe("city traffic polls", () => {
  const edge: MatchedEdge = {
    id: 1,
    wayId: 1,
    lengthM: 200,
    speedKph: 40,
    speedLimitKph: 70,
    roadClass: "secondary",
    beginShapeIndex: 0,
    endShapeIndex: 1,
  };

  it("writes the measured speed of a jam, and shows it as the city's", async () => {
    stubFetch(() => Response.json({ features: [rennes.features[2]] }));
    const { ctx } = pollContext(NOW);
    const matcher = {
      cached: () => null,
      locate: async () => [{ id: 1, lengthM: 200 }],
      match: async (r: { coords: unknown[] }) => ({
        edges: [edge],
        shape: r.coords,
        lengthM: 200,
      }),
    };
    const s = await createRennesFlowSource().poll({ ...ctx, matcher } as unknown as SourceContext);
    expect(s.edgeSpeeds.get(1)).toMatchObject({ speedKph: 12, origin: "rennes-flow:11654" });
    expect(s.flow[0]).toMatchObject({ source: "rennes-flow", level: "jam", speedKph: 12 });
  });

  it("slows an edge by the part of it that is jammed, not by its slowest metre", async () => {
    const at: [number, number] = [-1.6, 48.1];
    const reading = (lengthM: number, speedKph?: number) => ({
      edge: { ...edge, lengthM },
      whole: false,
      at,
      ...(speedKph ? { speed: { speedKph, freeFlowKph: 40, origin: "x" } } : {}),
    });
    const locate = async () => [{ id: 1, lengthM: 1000 }] as LocatedEdge[];
    // 13 m of a kilometre, next to a free reading or alone
    expect((await coveredSpeeds([reading(13, 8), reading(900)], { locate })).size).toBe(0);
    expect((await coveredSpeeds([reading(13, 8)], { locate })).size).toBe(0);
    // half of it at 10 km/h, the rest at 40: 0.0625 h for a kilometre
    const half = await coveredSpeeds([reading(500), reading(500, 10)], { locate });
    expect(half.get(1)?.speedKph).toBeCloseTo(16, 5);
    // an edge whose length isn't known stays as it is
    expect((await coveredSpeeds([reading(500, 10)], { locate: async () => [] })).size).toBe(0);
  });

  it("fails when the portal stopped updating, so the last state expires", async () => {
    stubFetch(() => Response.json(bordeaux));
    const { ctx, advance } = pollContext(NOW);
    const source = createBordeauxFlowSource();
    expect((await source.poll(ctx)).itemCount).toBe(3);
    advance(3600_000);
    await expect(source.poll(ctx)).rejects.toThrow("no current readings");
  });
});
