import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { describe, expect, it } from "vitest";
import { baseId, parseBwSituation } from "../src/sources/bw-roadworks.ts";
import { closureEdges, coverBothDirections, type NdwClosure } from "../src/sources/ndw-closures.ts";
import type { MatchedEdge } from "../src/valhalla.ts";
import { descendants, streamRecords, type XmlNode } from "../src/xml.ts";

async function situations(): Promise<XmlNode[]> {
  const out: XmlNode[] = [];
  async function* chunks() {
    // small chunks exercise the streaming parser
    const text = readFileSync(join(import.meta.dirname, "fixtures/bw-roadworks.xml"), "utf8");
    for (let i = 0; i < text.length; i += 1000) yield text.slice(i, i + 1000);
  }
  await streamRecords(chunks(), "situation", (n) => out.push(n));
  return out;
}

async function parseAll(iso: string): Promise<NdwClosure[]> {
  const now = Date.parse(iso);
  return (await situations()).flatMap((s) => parseBwSituation(s, now));
}

const byId = (items: NdwClosure[], suffix: string) => {
  const found = items.find((c) => c.event.id.endsWith(suffix));
  if (!found) throw new Error(`no item ${suffix}`);
  return found;
};

const near = (a: Position | undefined, b: Position | undefined) =>
  !!a && !!b && distanceM(a, b) < 25;

describe("BW roadworks (MobiData BW, DATEX II v2)", () => {
  it("groups each stretch's records by their base id", () => {
    const id = "165634783-165634785-165634788-165634798";
    expect(baseId(id)).toBe(id);
    expect(baseId(`${id}-sperrung`)).toBe(id);
    expect(baseId(`${id}-gegen`)).toBe(id);
    expect(baseId(`${id}-gegen-sperrung`)).toBe(id);
    expect(baseId(`${id}-0-sperrung`)).toBe(id);
  });

  it("closes the B31 at Geisingen in both directions while it is in force", async () => {
    const items = await parseAll("2026-12-01T12:00:00+01:00");
    const b31 = byId(items, "165634788-165634798");
    expect(b31.event).toMatchObject({
      source: "bw-roadworks",
      kind: "closure",
      measure: "roadClosed",
      road: "B31",
      active: true,
      blocking: true,
      routable: true,
      cause: "roadMaintenance",
      startsAt: "2026-11-16T00:00:00.000+01:00",
      endsAt: "2026-12-04T23:59:00.000+01:00",
    });
    expect(b31.event.penalized).toBeUndefined();
    // one line per direction, the opposite one drawn the other way round
    expect(b31.lines).toHaveLength(2);
    const [forward, reverse] = b31.lines as [Position[], Position[]];
    expect(near(reverse[0], forward[forward.length - 1])).toBe(true);
    expect(near(reverse[reverse.length - 1], forward[0])).toBe(true);
    // the event has only the first of them
    expect(b31.event.bothDirections).toBe(true);
    // the texts: what is done and the signposted detours, not the bare "Bauphase"
    expect(b31.event.description[0]).toBe("Erneuerung an der Decke");
    expect(b31.event.description.slice(1).every((d) => d.startsWith("Umleitung: "))).toBe(true);
    expect(b31.event.description).not.toContain("Bauphase");
  });

  it("turns round an opposite-direction line drawn like the forward one", async () => {
    // in the feed both records of this side road start at the same end
    const items = await parseAll("2026-12-01T12:00:00+01:00");
    const side = byId(items, "171629978-171629983");
    const [forward, reverse] = side.lines as [Position[], Position[]];
    expect(near(reverse[0], forward[forward.length - 1])).toBe(true);
    expect(side.event.road).toBeUndefined();
  });

  it("does so for a closure of a few metres too", async () => {
    const all = await situations();
    const lines = all
      .flatMap((s) => s.children.filter((r) => r.attrs.id?.includes("171629978-171629983")))
      .flatMap((r) => descendants(r, "posList"));
    for (const line of lines) line.text = "47.926560 8.589159 47.926600 8.589300";
    const now = Date.parse("2026-12-01T12:00:00+01:00");
    const side = byId(
      all.flatMap((s) => parseBwSituation(s, now)),
      "171629978-171629983",
    );
    const [forward, reverse] = side.lines as [Position[], Position[]];
    expect(reverse).toEqual([...forward].reverse());
    expect(side.event.bothDirections).toBe(true);
  });

  it("takes stretches one after the other on a bend for one direction", () => {
    const first: Position[] = [
      [9, 48.5],
      [9.01, 48.5],
    ];
    const next: Position[] = [
      [9.01, 48.5],
      [9.02, 48.505],
    ];
    expect(coverBothDirections([first, next])).toBe(false);
    expect(coverBothDirections([first, [...next].reverse()])).toBe(true);
  });

  it("reopens the road after the closure ends", async () => {
    const items = await parseAll("2026-12-05T00:00:00+01:00");
    const b31 = byId(items, "165634788-165634798");
    expect(b31.event.active).toBe(false);
    expect(b31.event.blocking).toBe(false);
    expect(b31.lines).toHaveLength(0);
    // still a routable report for trips planned while it was in force
    expect(b31.event.routable).toBe(true);
    expect(b31.event.bothDirections).toBe(true);
  });

  it("knows a site with records for one direction only", async () => {
    const now = Date.parse("2026-12-01T12:00:00+01:00");
    const oneSided = (await situations()).map((s) => ({
      ...s,
      children: s.children.filter((r) => !r.attrs.id?.includes("-gegen")),
    }));
    const b31 = byId(
      oneSided.flatMap((s) => parseBwSituation(s, now)),
      "165634788-165634798",
    );
    expect(b31.lines).toHaveLength(1);
    expect(b31.event.bothDirections).toBeUndefined();
  });

  it("closes a night closure only at night", async () => {
    const night = byId(await parseAll("2026-12-08T22:00:00+01:00"), "81904993-81904994");
    expect(night.event).toMatchObject({ road: "B38", active: true, blocking: true });
    expect(night.lines).toHaveLength(2);
    const day = byId(await parseAll("2026-12-08T12:00:00+01:00"), "81904993-81904994");
    expect(day.event.active).toBe(false);
    expect(day.event.blocking).toBe(false);
    expect(day.lines).toHaveLength(0);
  });

  it("closes closures entered for a year or more too: the works are real", async () => {
    const long = byId(await parseAll("2026-12-01T12:00:00+01:00"), "139945578-139945589");
    expect(long.event).toMatchObject({
      road: "L172",
      active: true,
      blocking: true,
      routable: true,
    });
    expect(long.event.penalized).toBeUndefined();
    expect(long.lines).toHaveLength(2);
  });

  it("shows works without a closure as roadworks, never routed", async () => {
    const items = await parseAll("2026-12-01T12:00:00+01:00");
    const works = byId(items, "170772081-170772395");
    expect(works.event).toMatchObject({
      kind: "roadworks",
      measure: "MaintenanceWorks",
      active: true,
      blocking: false,
    });
    expect(works.event.routable).toBeUndefined();
    expect(works.lines).toHaveLength(0);
    expect(works.event.description).toEqual(["Sonstiges"]);
    // a lane layout without a works record is shown the same way
    const layout = byId(items, "171963571-171963846");
    expect(layout.event).toMatchObject({
      kind: "roadworks",
      measure: "RoadOrCarriagewayOrLaneManagement",
      blocking: false,
    });
    // one report per stretch, not per record and direction
    expect(new Set(items.map((c) => c.event.id)).size).toBe(items.length);
    expect(items).toHaveLength(6);
  });
});

describe("closureEdges, one direction per line", () => {
  const edge = (id: number, wayId: number): MatchedEdge => ({
    id,
    wayId,
    lengthM: 100,
    speedKph: 50,
    use: "road",
    beginShapeIndex: 0,
    endShapeIndex: 1,
  });

  it("closes only the line's own direction", async () => {
    const line: Position[] = [
      [8.6, 47.9],
      [8.6, 47.901],
    ];
    const calls: number[] = [];
    const matcher = {
      async match(req: { coords: Position[] }) {
        calls.push(req.coords.length);
        return { edges: [edge(1, 100)], shape: req.coords, lengthM: 110 };
      },
    };
    const closure: NdwClosure = {
      event: {
        id: "bw-roadworks:test",
        source: "bw-roadworks",
        kind: "closure",
        title: "t",
        description: [],
        active: true,
        blocking: true,
        geometry: { type: "LineString", coordinates: line },
        updatedAt: "",
      },
      lines: [line],
      rampOnly: false,
    };
    const r = await closureEdges(closure, matcher, { oneWay: true });
    expect([...r.edges.keys()]).toEqual([1]);
    expect(calls).toHaveLength(1);
  });
});
