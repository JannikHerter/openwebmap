import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attikiSites,
  attikiSnapshot,
  attikiSpeeds,
  createAttikiOdosSource,
} from "../src/sources/attiki-odos.ts";
import type { LocatedEdge } from "../src/valhalla.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const catalogue = JSON.parse(
  readFileSync(new URL("./fixtures/attiki-sites.json", import.meta.url), "utf8"),
);
const xml = readFileSync(new URL("./fixtures/attiki-speeds.xml", import.meta.url), "utf8");
const now = Date.parse("2026-12-27T09:09Z");
const parse = (data = xml, at = now) => attikiSpeeds(Readable.from([data]), at);

describe("Attiki Odos", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("keeps measuring during a catalogue outage without retrying the table every minute", async () => {
    const source = createAttikiOdosSource();
    const { ctx, advance } = pollContext("2026-12-27T09:09Z");
    ctx.matcher.locate = async () => [];
    let queries = 0;
    stubFetch((url) =>
      url.includes("datastore_search")
        ? ++queries === 1
          ? Response.json(catalogue)
          : new Response(null, { status: 503 })
        : new Response(queries === 1 ? xml : xml.replaceAll("2026-12-27", "2026-12-28")),
    );
    expect((await source.poll(ctx)).itemCount).toBe(6);
    advance(86400_000);
    expect((await source.poll(ctx)).itemCount).toBe(6);
    advance(60000);
    expect((await source.poll(ctx)).itemCount).toBe(6);
    expect(queries).toBe(2);
  });
  it("takes direction from the numbered posts on each carriageway, even where eastbound runs south", () => {
    const sites = attikiSites(catalogue);
    expect(sites.get("3008")?.bearing).toBeCloseTo(166, -1);
    expect(sites.get("3003")?.bearing).toBeCloseTo(-14, -1);
    expect(sites.has("3001")).toBe(false);
    const duplicate = structuredClone(catalogue);
    duplicate.result.records[1] = duplicate.result.records[0];
    expect(() => attikiSites(duplicate)).toThrow(/duplicate/);
  });
  it("requires a working detector, enough traffic and a fresh, unambiguous minute in Athens", async () => {
    const values = await parse();
    expect(values.size).toBe(6);
    expect(values.get("3002")).toEqual({ speed: 112, measuredAt: "2026-12-27T09:08:00.000Z" });
    expect(values.has("3887")).toBe(false);
    expect(
      (await parse(xml.replaceAll("2026-12-27", "2026-07-27"), Date.parse("2026-07-27T08:09Z")))
        .size,
    ).toBe(6);
    expect((await parse(xml, now + 180000)).size).toBe(0);
    expect((await parse(xml, now - 120000)).size).toBe(0);
    expect(
      (
        await parse(
          xml.replaceAll("2026-12-27T11", "2026-10-25T03"),
          Date.parse("2026-10-25T01:09Z"),
        )
      ).size,
    ).toBe(0);
    expect((await parse(xml.replaceAll('status="1"', 'status="0"'))).size).toBe(0);
  });
  it("rejects a ramp, a parallel carriageway, and a competing edge, and combines paces on a shared edge", async () => {
    const sites = attikiSites(catalogue);
    const edge: LocatedEdge = {
      id: 1,
      wayId: 1,
      heading: 166,
      roadClass: "motorway",
      use: "road",
      distanceM: 4,
      percentAlong: 0.5,
      lengthM: 500,
      forward: true,
      bridge: false,
      names: [],
      speedKph: 80,
      speedLimitKph: 100,
      polyline: encodePolyline(
        [
          [23.87, 38.004],
          [23.8705, 38.002],
        ],
        6,
      ),
    };
    const read = (...near: LocatedEdge[]) =>
      attikiSnapshot(
        sites,
        new Map([
          ["3008", { speed: 30, measuredAt: "2026-12-27T09:08:00Z" }],
          ["3006", { speed: 60, measuredAt: "2026-12-27T09:08:00Z" }],
        ]),
        { locate: async () => near },
      );
    expect((await read({ ...edge, use: "ramp" })).flow).toHaveLength(0);
    expect((await read({ ...edge, heading: 346 })).flow).toHaveLength(0);
    expect((await read(edge, { ...edge, id: 2, distanceM: 5 })).flow).toHaveLength(0);
    expect((await read({ ...edge, lengthM: 7000 })).edgeSpeeds.size).toBe(0);
    expect((await read(edge)).edgeSpeeds.get(1)?.speedKph).toBeCloseTo(40);
  });
});
