import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Datex3Record } from "../src/datex3.ts";
import { classifyBisonFute, parseBisonFute } from "../src/sources/bison-fute.ts";
import {
  lambert93ToWgs84,
  parseQtvTable,
  parseQtvValue,
  type QtvValue,
  qtvSnapshot,
} from "../src/sources/bison-fute-flow.ts";
import { classifyDgt, parseSituation } from "../src/sources/dgt.ts";
import { applyStretches, FrozenCheck, type StretchItem } from "../src/sources/stretches.ts";
import type { Stretch } from "../src/stretch.ts";
import type { MatchResult } from "../src/valhalla.ts";
import { descendants, streamRecords, type XmlNode } from "../src/xml.ts";

const NOW = Date.parse("2026-12-23T13:14:00+01:00");
const read = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

async function records(file: string, name: string): Promise<XmlNode[]> {
  const nodes: XmlNode[] = [];
  async function* text() {
    yield read(file);
  }
  await streamRecords(text(), name, (n) => nodes.push(n));
  return nodes;
}
const dgt = async (now = NOW) =>
  (await records("dgt-situations.xml", "situation")).flatMap((s) =>
    classifyDgt(parseSituation(s, now), now),
  );
const bisonFute = async (now = NOW) =>
  (await records("bison-fute-events.xml", "situation")).flatMap((s) =>
    classifyBisonFute(parseBisonFute(s, now), now),
  );
const by = (items: StretchItem[], id: string) =>
  items.find((i) => i.event.id === id) as StretchItem;

/** Places every stretch on one edge of its own, of the given class. */
function placer(roadClass = "primary") {
  const asked: Stretch[] = [];
  return {
    asked,
    place: async (s: Stretch): Promise<MatchResult> => {
      asked.push(s);
      return {
        edges: [
          {
            id: asked.length,
            wayId: 1,
            lengthM: 1000,
            speedKph: 90,
            roadClass,
            beginShapeIndex: 0,
            endShapeIndex: 1,
          },
        ],
        shape: [s.from, s.to],
        lengthM: 1000,
      };
    },
  };
}
const apply = (items: StretchItem[], matcher: Pick<ReturnType<typeof placer>, "place"> | object) =>
  applyStretches(
    items,
    { matcher: matcher as never, now: () => NOW, log: () => {}, userAgent: "test" },
    "test",
  );

describe("DGT situations", () => {
  it("reads from → to as the driving direction, with road and kilometres", async () => {
    const item = by(await dgt(), "dgt:101");
    expect(item.stretch).toEqual({
      from: [-3, 40],
      to: [-2.98, 40],
      both: false,
      compassDeg: 90,
      side: "positive",
      road: "N-901",
      km: [10, 11.8],
      lengthM: expect.closeTo(1800, 3),
    });
    expect(item.event).toMatchObject({
      road: "N-901",
      title: "N-901 – Calzada cortada",
      measure: "carriagewayClosures",
      cause: "roadMaintenance",
      kind: "closure",
      description: ["km 10 – 11,8"],
      // no straight line across the country before the road is found
      geometry: { type: "Point", coordinates: [-3, 40] },
    });
  });

  it("closes what nobody gets through, and only that", async () => {
    const items = await dgt();
    expect(Object.fromEntries(items.map((i) => [i.event.id.slice(4), i.closure]))).toEqual({
      101: "hard", // each direction in a record of its own
      102: "hard",
      201: "hard", // the whole road
      301: "soft", // since 2023
      401: undefined, // the other carriageway takes the traffic
      402: undefined,
      501: undefined, // one carriageway, for a year
      601: undefined,
      602: undefined,
      701: undefined,
      801: undefined, // for lorries only
    });
    // nobody has touched it for a month, and it has no end
    expect(by(await dgt(NOW + 31 * 24 * 3600_000), "dgt:201").closure).toBe("soft");
    // months of works: not on a motorway
    expect(by(items, "dgt:101").sparesMotorways).toBe(true);
    expect(by(items, "dgt:201").sparesMotorways).toBeUndefined();
  });

  it("counts the opposite direction only on the same road, and for everyone", async () => {
    const [both] = (await records("dgt-situations.xml", "situation")).map((s) =>
      parseSituation(s, NOW),
    );
    const closures = (change: Partial<Datex3Record>) =>
      classifyDgt(
        (both ?? []).map((r) => (r.id === "102" ? { ...r, ...change } : r)),
        NOW,
      ).filter((i) => i.closure).length;
    expect(closures({})).toBe(2);
    expect(closures({ roadName: "Camino privado" })).toBe(0);
    expect(closures({ vehicleLimits: true })).toBe(0);
  });

  it("slows a queue reported today, not one from 2016", async () => {
    const items = await dgt();
    expect(by(items, "dgt:601").jamKph).toBe(40);
    expect(by(items, "dgt:602").jamKph).toBeUndefined();
  });

  it("shows a stranded vehicle as a point", async () => {
    expect(by(await dgt(), "dgt:701").event).toMatchObject({
      kind: "hazard",
      measure: "VehicleObstruction",
      road: "A-97",
      geometry: { type: "Point", coordinates: [-3.1, 40.1] },
    });
  });
});

describe("Bison Futé situations", () => {
  /** When the file was written, nearly an hour before `NOW`. */
  const WRITTEN = Date.parse("2026-12-23T12:24:33+01:00");
  const find = async (road: string, subtype: string, now = NOW) => {
    const items = await bisonFute(now);
    return items.filter((i) => i.event.road === road && i.event.title.includes(subtype));
  };

  it("reads a queue with its length along the road", async () => {
    const [queue] = await find("N12", "Bouchon", WRITTEN);
    expect(queue?.stretch).toMatchObject({
      road: "N12",
      compassDeg: 90,
      lengthM: 1792,
      both: false,
      from: [-1.7322974, 48.12569],
      to: [-1.7105559, 48.129803],
    });
    expect(queue?.jamKph).toBe(20);
    expect(queue?.event.direction).toBe("De Brest vers Paris");
  });

  it("closes a road closed both ways, until the report has been forgotten", async () => {
    expect((await find("N22", "Route fermée"))[0]?.closure).toBeUndefined();
    const [closed] = await find("N22", "Route fermée", Date.parse("2026-11-20T12:00:00+01:00"));
    expect(closed?.closure).toBe("hard");
    expect(closed?.stretch?.both).toBe(true);
  });

  it("leaves a road open that is closed to lorries, above a weight, or by night", async () => {
    const at = Date.parse("2026-11-20T12:00:00+01:00");
    const node = (await records("bison-fute-events.xml", "situation")).find((s) =>
      parseBisonFute(s, at).some((r) => r.roadName === "N22" && r.subtype === "roadClosed"),
    ) as XmlNode;
    const n = (name: string, children: XmlNode[] = [], text = ""): XmlNode => ({
      name,
      attrs: {},
      children,
      text,
    });
    const closes = (change: (record: XmlNode) => void) => {
      const copy = structuredClone(node);
      for (const r of copy.children) if (r.name === "situationRecord") change(r);
      return classifyBisonFute(parseBisonFute(copy, at), at).some((i) => i.closure);
    };
    const only = (what: XmlNode) => (r: XmlNode) =>
      r.children.push(n("forVehiclesWithCharacteristicsOf", [what]));
    expect(closes(() => {})).toBe(true);
    expect(closes(only(n("vehicleType", [], "anyVehicle")))).toBe(true);
    expect(closes(only(n("vehicleType", [], "lorry")))).toBe(false);
    expect(closes(only(n("grossWeightCharacteristic")))).toBe(false);
    const nights = n("validPeriod", [n("periodName", [], "Uniquement de nuit")]);
    expect(
      closes((r) => {
        const spec = descendants(r, "validityTimeSpecification")[0];
        spec?.children.push(nights);
      }),
    ).toBe(false);
  });

  it("slows a queue for two hours after the last word on it", async () => {
    // (its last update was at 10:56:24)
    const jam = async (now: number) => (await find("N12", "Bouchon", now))[0]?.jamKph;
    expect(await jam(Date.parse("2026-12-23T12:56:00+01:00"))).toBe(20);
    expect(await jam(Date.parse("2026-12-23T12:57:00+01:00"))).toBeUndefined();
  });

  it("leaves open: one way for months, a ramp, a mountain pass given as a point", async () => {
    for (const [road, title] of [
      ["A13", "Route fermée"],
      ["A4", "Route fermée"],
      ["D902", "pour l'hiver"],
    ] as const) {
      const [item] = await find(road, title);
      expect(item, road).toBeDefined();
      expect(item?.closure, road).toBeUndefined();
    }
  });

  it("drops records the publisher ended", async () => {
    expect((await bisonFute()).filter((i) => i.event.title.startsWith("N320 – Route"))).toEqual([]);
  });

  it("shows only the comments about the event", async () => {
    const texts = (await bisonFute()).flatMap((i) => i.event.description);
    expect(texts.some((t) => t.startsWith("Basculement de circulation"))).toBe(true);
    expect(texts.some((t) => /La mesure est obligatoire|Point particulier|CEI /.test(t))).toBe(
      false,
    );
  });
});

describe("FrozenCheck", () => {
  it("fails a poll of a file nobody has written to for a day", async () => {
    const check = new FrozenCheck();
    expect(() => check.verify(NOW)).toThrow("no dated records");
    for (const s of await records("bison-fute-events.xml", "situation"))
      check.see(parseBisonFute(s, NOW));
    expect(() => check.verify(NOW)).not.toThrow();
    expect(() => check.verify(NOW + 25 * 3600_000)).toThrow("nothing new in the feed since 2026-");
  });
});

describe("applyStretches", () => {
  it("closes both directions of a closed road and draws it where it was placed", async () => {
    const matcher = placer();
    const snapshot = await apply([by(await dgt(), "dgt:201")], matcher);
    expect(matcher.asked.map((s) => s.from)).toEqual([
      [-4.1, 43.1],
      [-4.1, 43.12],
    ]);
    expect([...snapshot.edgeSpeeds.values()].map((e) => e.closed)).toEqual([true, true]);
    // each direction for the apps, which tell the drivers of both
    expect(snapshot.events[0]?.closedRoads).toHaveLength(2);
    expect(snapshot.events[0]).toMatchObject({
      blocking: true,
      routable: true,
      geometry: { type: "LineString" },
    });
    expect(snapshot.matchedCount).toBe(1);
  });

  it("keeps months of works on a motorway out of routing", async () => {
    const snapshot = await apply([by(await dgt(), "dgt:101")], placer("motorway"));
    expect(snapshot.edgeSpeeds.size).toBe(0);
    expect(snapshot.events[0]?.blocking).toBe(false);
    expect(snapshot.events[0]?.routable).toBeUndefined();
    expect(snapshot.unmatched).toEqual([]);
  });

  it("says when a closure can't be placed, and leaves it a point", async () => {
    const snapshot = await apply([by(await dgt(), "dgt:101")], { place: async () => undefined });
    expect(snapshot.unmatched).toEqual(["dgt:101"]);
    expect(snapshot.events[0]?.geometry.type).toBe("Point");
    expect(snapshot.events[0]?.routable).toBeUndefined();
  });

  it("doesn't call a stretch unplaceable because Valhalla was away", async () => {
    const snapshot = await apply([by(await dgt(), "dgt:101")], {
      place: async () => {
        throw new Error("503");
      },
    });
    expect(snapshot.unmatched).toEqual([]);
    expect(snapshot.edgeSpeeds.size).toBe(0);
  });

  it("keeps the slower of two reports on an edge", async () => {
    const [queue] = (await dgt()).filter((i) => i.jamKph);
    const closed = by(await dgt(), "dgt:102");
    const same = { place: async () => await placer().place({ from: [0, 0], to: [1, 1] }) };
    for (const items of [
      [queue as StretchItem, closed],
      [closed, queue as StretchItem],
    ])
      expect((await apply(items, same)).edgeSpeeds.get(1)?.closed).toBe(true);
  });
});

describe("Bison Futé speeds", () => {
  it("reads Lambert 93", () => {
    // PROJ (gdaltransform -s_srs EPSG:2154 -t_srs EPSG:4326)
    const [lon, lat] = lambert93ToWgs84(572626.2, 6284049.5);
    expect(lon).toBeCloseTo(1.4216728703994, 7);
    expect(lat).toBeCloseTo(43.6440320052232, 7);
  });

  it("takes the driving direction from the carriageway letter", () => {
    const sites = parseQtvTable(read("bison-fute-refdir.csv"));
    // left out: no coordinates (MWO56.J1), start = end (MM313.k2)
    expect(sites.map((s) => s.id)).toEqual(["MB631.B8", "MB233.Z1", "MB233.Z2"]);
    const [north, , west] = sites;
    // G: against the reference points, so the table's end comes first
    expect(north?.stretch).toMatchObject({ road: "A620", compassDeg: 0 });
    expect((north?.stretch.to[1] ?? 0) > (north?.stretch.from[1] ?? 0)).toBe(true);
    expect(west?.stretch.compassDeg).toBe(0);
  });

  it("reads a site's speed, unless almost nobody drove", async () => {
    const values = (await records("bison-fute-qtv.xml", "siteMeasurements")).map(parseQtvValue);
    expect(values).toEqual([
      { id: "MB631.B8", value: { speedKph: 80, measuredAt: "2026-12-23T13:06:00.000+01:00" } },
      undefined,
    ]);
  });

  it("puts a speed on its stretch, and slows only what is slow and fresh", async () => {
    const sites = parseQtvTable(read("bison-fute-refdir.csv"));
    const at = "2026-12-23T13:06:00.000+01:00";
    const values = new Map<string, QtvValue>([
      ["MB631.B8", { speedKph: 30, measuredAt: at }],
      ["MB233.Z1", { speedKph: 88, measuredAt: at }],
      ["MB233.Z2", { speedKph: 20, measuredAt: "2026-12-23T12:36:00.000+01:00" }],
    ]);
    const snapshot = await qtvSnapshot(sites, values, placer(), NOW);
    expect(snapshot.itemCount).toBe(2);
    expect(snapshot.flow.map((f) => [f.id, f.level])).toEqual([
      ["bison-fute-flow:MB631.B8", expect.any(String)],
      ["bison-fute-flow:MB233.Z1", "free"],
    ]);
    expect([...snapshot.edgeSpeeds.values()].map((e) => e.speedKph)).toEqual([30]);
  });
});
