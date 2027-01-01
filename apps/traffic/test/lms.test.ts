import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { describe, expect, it } from "vitest";
import { lineOf, parseBwIncident } from "../src/sources/bw-incidents.ts";
import { type HamburgFeature, hamburgUrl, parseHamburgFeatures } from "../src/sources/hamburg.ts";
import { lmsKind, lmsText, lmsTrust, oneLaneAlternating, partTime } from "../src/sources/lms.ts";
import { applyItems, type Classified } from "../src/sources/situations.ts";
import type { SourceContext } from "../src/sources/types.ts";
import type { MatchedEdge } from "../src/valhalla.ts";
import { streamRecords, type XmlNode } from "../src/xml.ts";

const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);

async function bwSituations(): Promise<XmlNode[]> {
  const out: XmlNode[] = [];
  async function* chunks() {
    const text = readFileSync(fixture("bw-incidents.xml"), "utf8");
    for (let i = 0; i < text.length; i += 1000) yield text.slice(i, i + 1000);
  }
  await streamRecords(chunks(), "situation", (n) => out.push(n));
  return out;
}

async function bw(iso: string): Promise<Classified[]> {
  const now = Date.parse(iso);
  return (await bwSituations())
    .map((s) => parseBwIncident(s, now))
    .filter((c): c is Classified => !!c);
}

const hamburgFeatures = () =>
  (
    JSON.parse(readFileSync(fixture("hamburg-meldungen.json"), "utf8")) as {
      features: HamburgFeature[];
    }
  ).features;

const find = (items: Classified[], part: string) => {
  const found = items.find((c) => c.event.id.includes(part));
  if (!found) throw new Error(`no item ${part}`);
  return found;
};

const first = (line: Position[] | undefined) => line?.[0] as Position;
const last = (line: Position[] | undefined) => line?.[line.length - 1] as Position;

describe("LMS texts", () => {
  it("splits the report into where, the stretch and what", () => {
    expect(
      lmsText(
        "B10 Stuttgart Richtung Mühlacker\nAusfahrt Stuttgart-Stammheim\ngesperrt, Bauarbeiten",
      ),
    ).toEqual({
      title: "B10 Stuttgart Richtung Mühlacker",
      description: ["Ausfahrt Stuttgart-Stammheim", "gesperrt, Bauarbeiten"],
      road: "B10",
    });
    expect(lmsText("L 2255 Weilimdorf").road).toBe("L2255");
    expect(lmsText("Stuttgart, Ulmer Straße").road).toBeUndefined();
    expect(lmsText(undefined)).toEqual({ title: "", description: [] });
  });

  it("calls only a reported queue a jam", () => {
    expect(lmsKind("AbnormalTraffic", "queuingTraffic")).toBe("jam");
    expect(lmsKind("AbnormalTraffic", "slowTraffic")).toBe("slow-traffic");
    // "Abbiegen nach links nicht möglich", the detour traffic next to a closure
    expect(lmsKind("AbnormalTraffic", "other")).toBe("other");
    expect(lmsKind("AbnormalTraffic", undefined)).toBe("other");
    expect(lmsKind("Accident", undefined)).toBe("accident");
  });

  it("knows closures that only apply at certain times", () => {
    expect(partTime("gesperrt, bis 31.12.2027, zwischen Fr 17:00 Uhr und Mo 09:00 Uhr")).toBe(true);
    expect(partTime("nachts gesperrt")).toBe(true);
    expect(partTime("jeweils von 9 bis 15 Uhr gesperrt")).toBe(true);
    expect(partTime("gesperrt, bis 07.12.2026 ca. 05:00 Uhr")).toBe(false);
    expect(partTime("gesperrt, Baustelle, bis voraussichtlich 22.12.2026")).toBe(false);
  });

  it("tells one lane with traffic taking turns from a closure", () => {
    expect(oneLaneAlternating("Hamburg, X\nhalbseitig gesperrt, Blockabfertigung")).toBe(true);
    expect(oneLaneAlternating("L 1080\nBlockabfertigung mit Ampel")).toBe(true);
    expect(oneLaneAlternating("K 7413\nwechselseitig gesperrt, Ampelregelung")).toBe(true);
    expect(oneLaneAlternating("K 7413\nVollsperrung, halbseitig gesperrt ab 18 Uhr")).toBe(false);
    expect(oneLaneAlternating("B 10\nin beiden Richtungen gesperrt")).toBe(false);
    expect(oneLaneAlternating("Hamburg, Am Dalmannkai in Richtung Osten\ngesperrt")).toBe(false);
  });

  it("closes long planned works however long, not a years-old open-ended report", () => {
    const now = Date.parse("2026-12-05T08:00:00Z");
    const text = "K 7413 Ehingen\nzwischen A und B\ngesperrt";
    expect(
      lmsTrust(
        "x",
        undefined,
        Date.parse("2026-03-30T06:00:00Z"),
        Date.parse("2027-06-30T06:00:00Z"),
        text,
        now,
      ),
    ).toBe("hard");
    // a market entered for weeks stays a penalty
    expect(
      lmsTrust(
        "x",
        "publicEvent",
        Date.parse("2026-12-01T00:00:00Z"),
        Date.parse("2026-12-24T00:00:00Z"),
        text,
        now,
      ),
    ).toBe("soft");
  });

  it("trusts a fresh open-ended closure, not a years-old one", () => {
    const now = Date.parse("2026-12-05T08:00:00Z");
    const text = "B30 Biberach Richtung Friedrichshafen\n…\nvorübergehend gesperrt";
    expect(
      lmsTrust("x", undefined, Date.parse("2026-12-05T06:19:39Z"), Number.NaN, text, now),
    ).toBe("hard");
    expect(
      lmsTrust("x", undefined, Date.parse("2023-09-27T03:05:12Z"), Number.NaN, text, now),
    ).toBe("soft");
    // one direction closed, the other one-way: fine when the closed one is named up front
    const named =
      "Hamburg, Am Dalmannkai in Richtung Osten\n…\ngesperrt\nEinbahnstraßenregelung Richtung Westen";
    const unnamed =
      "Hamburg, Wellingsbütteler Landstraße\n…\ngesperrt\nEinbahnstraßenregelung stadteinwärts";
    const start = Date.parse("2026-11-01T00:00:00Z");
    const end = Date.parse("2026-12-31T00:00:00Z");
    expect(lmsTrust("x", undefined, start, end, named, now)).toBe("hard");
    expect(lmsTrust("x", undefined, start, end, unnamed, now)).toBe("soft");
  });
});

describe("BW traffic reports (Landesmeldestelle, DATEX II v2)", () => {
  const NOW = "2026-12-05T08:00:00Z";

  it("closes a one-way report in its own direction, along the whole line", async () => {
    const ulmer = find(await bw(NOW), "29100_TIC");
    expect(ulmer.event).toMatchObject({
      source: "bw-incidents",
      kind: "closure",
      title: "Stuttgart, Ulmer Straße, Richtung Talstraße/Gaisburger Brücke",
      active: true,
      blocking: true,
      routable: true,
      cause: "roadMaintenance",
      startsAt: "2026-08-10T06:49:01Z",
      endsAt: "2026-12-22T22:59:00Z",
    });
    expect(ulmer.event.description[0]).toBe("zwischen Neckarwiesenstraße und Köslerstraße");
    expect(ulmer).toMatchObject({ closure: "hard", oneWay: true, rampOnly: false });
    // only the closure record's line, not the works' and detour traffic's copies of it
    expect(ulmer.lines).toHaveLength(1);
    // in driving direction: from Neckarwiesenstraße north-west towards Gaisburger Brücke
    const [line] = ulmer.lines;
    expect(first(line)[1]).toBeLessThan(last(line)[1]);
    expect(first(line)[0]).toBeGreaterThan(last(line)[0]);
    // the AbnormalTraffic record without a type (detour traffic) doesn't slow anything
    expect(ulmer.jamKph).toBeUndefined();
  });

  it("closes both directions of a two-way report, one line each", async () => {
    const b = find(await bw(NOW), "29534_TIC");
    expect(b.event).toMatchObject({ kind: "closure", blocking: true });
    expect(b.lines).toHaveLength(2);
    const [there, back] = b.lines;
    expect(distanceM(first(there), last(back))).toBeLessThan(50);
    expect(distanceM(last(there), first(back))).toBeLessThan(50);
  });

  it("only closes the ramp when the report says so", async () => {
    const ramp = find(await bw(NOW), "28203_TIC");
    expect(ramp.event).toMatchObject({ kind: "closure", blocking: true, rampOnly: true });
    expect(ramp.rampOnly).toBe(true);
  });

  it("closes the road for a fresh accident without an end", async () => {
    const accident = find(await bw(NOW), "676876_D");
    expect(accident.event).toMatchObject({ kind: "closure", road: "B30", blocking: true });
    expect(accident.event.endsAt).toBeUndefined();
  });

  it("shows lane closures and hazards without changing routes", async () => {
    const items = await bw(NOW);
    const lanes = find(items, "16991_TIC");
    expect(lanes.event).toMatchObject({ kind: "roadworks", road: "B14", blocking: false });
    expect(lanes.closure).toBeUndefined();
    expect(lanes.lines).toHaveLength(0);
    const person = find(items, "676884_D");
    expect(person.event).toMatchObject({ kind: "hazard", road: "A5", cause: "obstruction" });
    expect(person.lines).toHaveLength(0);
  });

  it("leaves out cleared reports and reports nothing twice", async () => {
    const items = await bw(NOW);
    // "A81 … Gefahr besteht nicht mehr": suspended and cancelled
    expect(items.some((c) => c.event.id.includes("676882_D"))).toBe(false);
    expect(items).toHaveLength(6);
    expect(new Set(items.map((c) => c.event.id)).size).toBe(items.length);
  });

  it("reopens the road after the report's end", async () => {
    const ulmer = find(await bw("2026-12-23T00:00:00Z"), "29100_TIC");
    expect(ulmer.event).toMatchObject({ active: false, blocking: false, routable: true });
    expect(ulmer.lines).toHaveLength(0);
    expect(ulmer.closure).toBeUndefined();
  });

  it("puts the line's points in their numbered order", async () => {
    const [situation] = await bwSituations();
    const record = (situation as XmlNode).children.find((c) => c.name === "situationRecord");
    const line = lineOf(record as XmlNode);
    expect(line.length).toBeGreaterThan(2);
    // consecutive points are close together (no jump back and forth)
    for (let i = 1; i < line.length; i++)
      expect(distanceM(line[i - 1] as Position, line[i] as Position)).toBeLessThan(400);
  });
});

describe("Hamburg traffic reports (Polizei Hamburg, WFS)", () => {
  const NOW = Date.parse("2026-12-05T08:00:00Z");

  it("asks for the reports in force now or within a week", () => {
    const url = new URL(hamburgUrl(NOW));
    expect(url.pathname).toBe("/wfs_verkehrsinformation");
    const q = url.searchParams;
    expect(q.get("typeNames")).toBe("de.hh.up:meldungen_linien");
    expect(q.get("srsName")).toBe("EPSG:4326");
    expect(q.get("outputFormat")).toBe("application/geo+json");
    expect(q.get("FILTER")).toContain(
      "<fes:PropertyIsGreaterThan><fes:ValueReference>end</fes:ValueReference><fes:Literal>2026-12-05T08:00:00.000Z",
    );
    expect(q.get("FILTER")).toContain(
      "<fes:PropertyIsLessThan><fes:ValueReference>start</fes:ValueReference><fes:Literal>2026-12-12T08:00:00.000Z",
    );
  });

  it("keeps the WFS line in the reported driving direction", () => {
    const items = parseHamburgFeatures(hamburgFeatures(), NOW);
    const kai = find(items, "915388");
    expect(kai.event).toMatchObject({
      source: "hamburg",
      kind: "closure",
      title: "Hamburg, Am Dalmannkai in Richtung Osten",
      blocking: true,
      startsAt: "2025-11-18T07:16:04.161Z",
      endsAt: "2027-12-31T22:59:00.000Z",
    });
    expect(kai.event.penalized).toBeUndefined();
    expect(kai).toMatchObject({ closure: "hard", oneWay: true });
    // "in Richtung Osten": longitude increases
    const [line] = kai.lines;
    expect(last(line)[0]).toBeGreaterThan(first(line)[0]);
  });

  it("only schedules dated lines in the seven-day window, never point reports", () => {
    const kai = hamburgFeatures().find((f) =>
      f.properties.id?.includes("915388"),
    ) as HamburgFeature;
    const future = { ...kai, properties: { ...kai.properties, start: "2026-12-06T08:00:00" } };
    expect(parseHamburgFeatures([future], NOW)[0]).toMatchObject({
      event: { active: false, blocking: false, routable: true },
      lines: [],
    });
    for (const start of ["invalid", "2026-12-12T08:00:00"]) {
      expect(
        parseHamburgFeatures([{ ...kai, properties: { ...kai.properties, start } }], NOW),
      ).toEqual([]);
    }
    const point = { ...kai, geometry: { type: "Point", coordinates: [9.99, 53.54] } };
    expect(parseHamburgFeatures([point], NOW)).toEqual([]);
  });

  it("shows one lane closed with traffic taking turns as roadworks, not a closure", () => {
    // the shape of Lohbrügger Landstraße's report (2026-12), on the Dalmannkai's record
    const features = hamburgFeatures().map((f) =>
      f.properties?.id?.includes("915388")
        ? {
            ...f,
            properties: {
              ...f.properties,
              description:
                "Hamburg, Lohbrügger Landstraße\nzwischen Sander Damm und Binnenfeldredder\nhalbseitig gesperrt, Blockabfertigung, Verkehrsregelung durch provisorische Ampelanlagen",
            },
          }
        : f,
    );
    const works = find(parseHamburgFeatures(features, NOW), "915388");
    expect(works.event).toMatchObject({ kind: "roadworks", blocking: false });
    expect(works.event.penalized).toBeUndefined();
    expect(works.closure).toBeUndefined();
    expect(works.lines).toEqual([]);
  });

  it("closes both ways where the report names no direction", () => {
    const items = parseHamburgFeatures(hamburgFeatures(), NOW);
    const both = find(items, "638635");
    expect(both.oneWay).toBe(false);
    // entered for ten years: a road closed for good (until OSM has it so), closed
    expect(both.event).toMatchObject({ blocking: true, routable: true });
    expect(both.closure).toBe("hard");
  });

  it("only penalizes a weekend closure", () => {
    const weekend = find(parseHamburgFeatures(hamburgFeatures(), NOW), "764262");
    expect(weekend.event).toMatchObject({ blocking: false, penalized: true });
  });

  it("slows a reported queue in its driving direction while it lasts", () => {
    const during = Date.parse("2024-11-14T08:00:00Z");
    const items = parseHamburgFeatures(hamburgFeatures(), during);
    const queue = find(items, "796066");
    expect(queue.event).toMatchObject({ kind: "jam", road: "A1", active: true });
    expect(queue.jamKph).toBe(20);
    // A1 towards Bremen runs south from Harburg
    const [line] = queue.lines;
    expect(last(line)[1]).toBeLessThan(first(line)[1]);
    const lorry = find(items, "796091");
    expect(lorry.event).toMatchObject({ kind: "hazard", cause: "vehicleObstruction" });
    expect(lorry.jamKph).toBeUndefined();
    // Both have since expired.
    expect(
      parseHamburgFeatures(hamburgFeatures(), NOW).some((i) => i.event.id === queue.event.id),
    ).toBe(false);
  });

  it("shows roadworks without a closure", () => {
    const works = find(parseHamburgFeatures(hamburgFeatures(), NOW), "794992");
    expect(works.event).toMatchObject({ kind: "roadworks", blocking: false });
    expect(works.lines).toHaveLength(0);
  });
});

describe("matching the reports", () => {
  const edge = (id: number): MatchedEdge => ({
    id,
    wayId: 100,
    lengthM: 100,
    speedKph: 50,
    use: "road",
    beginShapeIndex: 0,
    endShapeIndex: 1,
  });

  it("matches a one-way closure once, a two-way one in both directions", async () => {
    const calls: number[] = [];
    const ctx = {
      userAgent: "test",
      log: () => {},
      now: () => 0,
      matcher: {
        async match(req: { coords: Position[] }) {
          calls.push(req.coords.length);
          return { edges: [edge(calls.length)], shape: req.coords, lengthM: 110 };
        },
      },
    } as unknown as SourceContext;
    const items = parseHamburgFeatures(hamburgFeatures(), Date.parse("2026-12-05T08:00:00Z"));
    const kai = find(items, "915388");
    const snapshot = await applyItems([kai], ctx, "hamburg");
    expect(calls).toHaveLength(1);
    expect(snapshot.edgeSpeeds.get(1)).toMatchObject({ speedKph: 0, closed: true });
    calls.length = 0;
    const both = find(items, "638635");
    await applyItems([both], ctx, "hamburg");
    expect(calls).toHaveLength(2);
  });
});
