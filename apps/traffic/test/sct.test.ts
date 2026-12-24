import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { directionOf, parseSct, postsBetween, type Route, readRoutes } from "../src/sources/sct.ts";
import { headingDeg, opposed } from "../src/stretch.ts";
import { streamRecords, type XmlNode } from "../src/xml.ts";

const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8");

async function recordsOf(file: string, name: string): Promise<XmlNode[]> {
  const out: XmlNode[] = [];
  await streamRecords(
    (async function* () {
      yield read(`fixtures/${file}`);
    })(),
    name,
    (r) => out.push(r),
  );
  return out;
}

const routes = readRoutes(read("../src/sources/catalonia-posts.txt"));
const records = await recordsOf("sct-incidents.xml", "mct2_v_afectacions_data");
const directions = new Map(
  (await recordsOf("sct-incidents.rss", "item")).flatMap((item) => {
    const direction = directionOf(item);
    return direction ? [direction] : [];
  }),
);
const fieldOf = (r: XmlNode, name: string) => r.children.find((c) => c.name === name)?.text ?? "";

/** A road's report, `hours` after its version, with some fields changed. */
function report(
  road: string,
  hours = 1,
  change: Record<string, string> = {},
  compass: ReadonlyMap<string, number> = directions,
) {
  const found = records.find((r) => fieldOf(r, "carretera") === road);
  if (!found) throw new Error(`no report on the ${road}`);
  const children = found.children
    .filter((c) => !(c.name in change))
    .concat(
      Object.entries(change).map(([name, text]) => ({ name, text, attrs: {}, children: [] })),
    );
  const now = Date.parse(fieldOf(found, "data")) + hours * 3600_000;
  return parseSct({ ...found, children }, routes, compass, now);
}

/** Whether a report's stretch runs against the compass direction of the RSS. */
const against = (item: ReturnType<typeof report>) =>
  opposed(
    headingDeg(item?.stretch?.from as Position, item?.stretch?.to as Position),
    item?.stretch?.compassDeg as number,
  );

describe("reports of the Servei Català de Trànsit", () => {
  it("finds a queue's stretch by its kilometres, driven from its tail to its head", () => {
    const ring = report("B-10");
    expect(ring?.event).toMatchObject({
      id: "sct:1535233",
      kind: "jam",
      title: "B-10 – Circulació amb retencions",
      description: ["Circulació", "km 2 – 4", "NUS TRINITAT"],
      road: "B-10",
      updatedAt: "2026-12-24T12:03:23.000Z",
    });
    // to the Trinitat interchange in the north, where the kilometres start
    expect(ring?.stretch).toMatchObject({ road: "B-10", compassDeg: 0, lengthM: 2000 });
    expect(ring?.stretch?.via).toHaveLength(1);
    expect(ring?.stretch?.from[1]).toBeLessThan(ring?.stretch?.to[1] as number);
    // the RSS says the same of every queue and closure
    for (const road of ["B-10", "B-20", "C-58", "A-27"]) expect(against(report(road))).toBe(false);
  });

  it("takes works in the direction they are given, which the compass can contradict", () => {
    expect(against(report("A-2"))).toBe(false);
    expect(report("AP-7")?.stretch).toBeDefined();
    // without a compass direction there is no telling
    expect(report("A-2", 1, {}, new Map())?.stretch).toBeUndefined();
    expect(report("B-10", 1, {}, new Map())).toMatchObject({ event: { kind: "jam" } });
    expect(report("B-10", 1, {}, new Map())?.jamKph).toBeUndefined();
    const both = report("A-27", 1, { sentit: "Ambdos sentits" }, new Map());
    expect(both).toMatchObject({ event: { measure: "roadClosed" }, stretch: { both: true } });
  });

  it("averages the speed where a queue ends between two posts", () => {
    expect(report("B-10")?.jamKph).toBe(20);
    // 1.5 of 2 km
    expect(report("C-58")).toMatchObject({ jamKph: 25, stretch: { lengthM: 2000 } });
  });

  it("closes a road after an accident, for some hours", () => {
    expect(report("A-27")).toMatchObject({
      closure: "hard",
      event: { kind: "closure", cause: "accident", measure: "carriagewayClosures" },
      stretch: { both: false, lengthM: 1000 },
    });
    expect(report("A-27", 13)?.closure).toBeUndefined();
    const lorries = { cap_a: "TALL PER A CAMIONS DE MÉS DE 7,5 T" };
    expect(report("A-27", 1, lorries)?.closure).toBeUndefined();
    // km 85 to 85.5: never closes more than that
    const short = report("C-16");
    expect(short?.event.kind).toBe("closure");
    expect(short?.closure).toBeUndefined();
  });

  it("doesn't slow a road for a queue nobody has reported on for hours", () => {
    expect(report("B-10", 3.9)?.jamKph).toBe(20);
    expect(report("B-10", 4.1)?.jamKph).toBeUndefined();
  });

  it("only shows works that close a road, busy traffic and fog", () => {
    const busy = { descripcio: "Circulació intensa" };
    const fog = { descripcio: "Boira densa", descripcio_tipus: "Meterologia" };
    for (const [item, kind] of [
      [report("C-28"), "roadworks"],
      [report("A-2"), "roadworks"],
      [report("BV-2135"), "roadworks"],
      [report("B-10", 1, busy), "slow-traffic"],
      [report("B-10", 1, fog), "hazard"],
    ] as const) {
      expect(item?.event).toMatchObject({ kind, blocking: false });
      expect([item?.closure, item?.closesLater, item?.jamKph]).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    }
  });

  it("shows a report at its point where the kilometres lead nowhere", () => {
    const without = report("B-10", 1, { pk_inici: "", pk_fi: "" });
    expect(without?.stretch).toBeUndefined();
    expect(without?.event).toMatchObject({
      description: ["Circulació", "NUS TRINITAT"],
      geometry: { type: "Point" },
    });
    expect(report("B-10", 1, { pk_inici: "702.00", pk_fi: "704.00" })?.stretch).toBeUndefined();
  });
});

describe("kilometre posts", () => {
  /** Posts every kilometre (0.009° of latitude), without some. */
  const route = (lon: number, without: number[] = []): Route =>
    new Map(
      [0, 1, 2, 3, 4, 5, 6]
        .filter((km) => !without.includes(km))
        .map((km): [number, Position] => [km, [lon, 41 + km * 0.009]]),
    );
  const kms = (found: { posts: Position[] } | undefined) =>
    found?.posts.map((p) => Math.round((p[1] - 41) / 0.009));

  it("rounds a stretch outwards or inwards", () => {
    const near: Position = [2, 41.027];
    expect(kms(postsBetween([route(2)], 1.4, 4.2, near, true))).toEqual([1, 2, 3, 4, 5]);
    expect(kms(postsBetween([route(2)], 1.4, 4.2, near, false))).toEqual([2, 3, 4]);
    expect(kms(postsBetween([route(2)], 2, 4, near, false))).toEqual([2, 3, 4]);
    expect(postsBetween([route(2)], 2.4, 3.4, near, false)).toBeUndefined();
  });

  it("does without a missing post", () => {
    const near: Position = [2, 41.027];
    expect(postsBetween([route(2, [3])], 1, 5, near, true)).toMatchObject({ km: 4 });
    expect(kms(postsBetween([route(2, [1, 5])], 1, 5, near, true))).toEqual([2, 3, 4]);
    expect(postsBetween([route(2, [1, 2])], 1, 5, near, true)).toBeUndefined();
  });

  it("takes the nearest route, and none that is far", () => {
    const [here, beside] = [route(2), route(2.002)];
    const found = postsBetween([beside, here], 1, 5, [2.0004, 41.027], true);
    expect(found?.posts[0]?.[0]).toBe(2);
    expect(postsBetween([here], 1, 5, [2.004, 41.027], true)).toBeUndefined();
  });
});
