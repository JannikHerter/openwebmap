import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSctSource,
  directionOf,
  parseSct,
  postsBetween,
  type Route,
  readRoutes,
} from "../src/sources/sct.ts";
import { angleBetween, headingDeg, type Stretch } from "../src/stretch.ts";
import { streamRecords, type XmlNode } from "../src/xml.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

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

/** The compass direction of one road's report, instead of the RSS's. */
const compassOf = (road: string, deg: number): ReadonlyMap<string, number> => {
  const found = records.find((r) => fieldOf(r, "carretera") === road) as XmlNode;
  return new Map([[fieldOf(found, "identificador").slice(0, -2), deg]]);
};

/** Degrees between a report's stretch and the compass direction of the RSS. */
const offCompass = (item: ReturnType<typeof report>, compassDeg: number) =>
  angleBetween(
    headingDeg(item?.stretch?.from as Position, item?.stretch?.to as Position),
    compassDeg,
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
    expect(ring?.stretch).toMatchObject({ road: "B-10", both: false, lengthM: 2000 });
    expect(ring?.stretch?.via).toHaveLength(1);
    expect(ring?.stretch?.from[1]).toBeLessThan(ring?.stretch?.to[1] as number);
    // the RSS says the same of every queue and closure
    expect(offCompass(report("B-10"), 0)).toBeLessThan(67.5);
    expect(offCompass(report("B-20"), 0)).toBeLessThan(67.5);
    expect(offCompass(report("C-58"), 180)).toBeLessThan(67.5);
    expect(offCompass(report("A-27"), 0)).toBeLessThan(67.5);
  });

  it("puts the posts in between in driving direction", () => {
    const southwards = report(
      "B-10",
      1,
      { pk_inici: "6.00", pk_fi: "2.00" },
      compassOf("B-10", 180),
    );
    const northwards = report("B-10", 1, { pk_inici: "2.00", pk_fi: "6.00" });
    const via = northwards?.stretch?.via ?? [];
    expect(via).toHaveLength(3);
    expect(via).toEqual(via.toSorted((a, b) => a[1] - b[1]));
    expect(southwards?.stretch?.via).toEqual(via.toReversed());
  });

  it("leaves out a stretch that doesn't go where the compass says", () => {
    expect(offCompass(report("A-2"), 90)).toBeLessThan(67.5); // works, as given
    // "km 233 – 233.5, north, towards Barcelona": the kilometres rise westwards there, 93° off
    expect(report("AP-7")?.stretch).toBeUndefined();
    for (const pk of [
      { pk_inici: "233.00", pk_fi: "235.00" },
      { pk_inici: "235.00", pk_fi: "233.00" },
    ]) {
      const queue = { descripcio_tipus: "Retenció", descripcio: "Circulació amb retencions" };
      const item = report("AP-7", 1, { ...queue, ...pk });
      expect(item?.event.kind).toBe("jam");
      expect([item?.stretch, item?.jamKph]).toEqual([undefined, undefined]);
    }
    expect(report("B-10", 1, {}, compassOf("B-10", 180))?.jamKph).toBeUndefined();
  });

  it("applies nothing one-way without a compass direction", () => {
    const none = new Map();
    expect(report("A-2", 1, {}, none)?.stretch).toBeUndefined();
    expect(report("B-10", 1, {}, none)).toMatchObject({ event: { kind: "jam" } });
    expect(report("B-10", 1, {}, none)?.jamKph).toBeUndefined();
    const both = report("A-27", 1, { sentit: "Ambdos sentits" }, none);
    expect(both).toMatchObject({ event: { measure: "roadClosed" }, stretch: { both: true } });
  });

  it("averages the speed where a queue ends between two posts", () => {
    expect(report("B-10")?.jamKph).toBe(20);
    // 1.5 of 2 km
    expect(report("C-58")).toMatchObject({ jamKph: 25, stretch: { lengthM: 2000 } });
  });

  it("closes a road after an accident or a breakdown, for some hours", () => {
    expect(report("A-27")).toMatchObject({
      closure: "hard",
      event: { kind: "closure", cause: "accident", measure: "carriagewayClosures" },
      stretch: { both: false, lengthM: 1000 },
    });
    expect(report("A-27", 1, { causa: "Avaria" })?.closure).toBe("hard");
    expect(report("A-27", 13)?.closure).toBeUndefined();
    // km 85 to 85.5: never closes more than that
    const short = report("C-16");
    expect(short?.event.kind).toBe("closure");
    expect(short?.closure).toBeUndefined();
  });

  it("doesn't close a road for some vehicles or hours only, later on, or for another reason", () => {
    for (const cap_a of [
      "TALL PER A CAMIONS DE MÉS DE 7,5 T",
      "HORARI: 22 a 6h",
      "HORARI NOCTURN",
      "ACCÉS EXCLUSIU VEÏNS",
      "TANCAT ACCÉS A LA C-14",
    ])
      expect(report("A-27", 1, { cap_a })?.closure).toBeUndefined();
    expect(report("A-27", -1)?.closure).toBeUndefined();
    expect(report("A-27", 1, { data: "" })?.closure).toBeUndefined();
    expect(report("A-27", 1, { causa: "Obres en general" })?.closure).toBeUndefined();
    const snow = report("A-27", 1, { descripcio_tipus: "Meterologia" });
    expect(snow?.event.kind).toBe("hazard");
    expect(snow?.closure).toBeUndefined();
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
    for (const [pk_inici, pk_fi] of [
      ["702.00", "704.00"],
      ["2.50", "2.50"],
    ] as const)
      expect(report("B-10", 1, { pk_inici, pk_fi })?.stretch).toBeUndefined();
  });
});

describe("the poll", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answers = (rss: string, gml: string) => (url: string) =>
    new Response(url.endsWith("RSS.xml") ? rss : gml);
  const [rss, gml] = [read("fixtures/sct-incidents.rss"), read("fixtures/sct-incidents.xml")];

  it("takes the directions from the RSS and applies the queues", async () => {
    const urls = stubFetch(answers(rss, gml));
    const { ctx } = pollContext("2026-12-24T13:20:00Z");
    const placed: (string | undefined)[] = [];
    Object.assign(ctx.matcher, {
      place: async (s: Stretch) => {
        placed.push(s.road);
        return {
          edges: [{ id: placed.length, speedKph: 80, lengthM: 1000 }],
          shape: [s.from, s.to],
          lengthM: 1000,
        };
      },
    });
    const snapshot = await createSctSource().poll(ctx);
    expect(urls).toHaveLength(2);
    expect(snapshot.events).toHaveLength(9);
    expect(placed).toEqual(expect.arrayContaining(["A-27", "B-10", "B-20", "C-58", "A-2"]));
    // three queues and the closure
    expect(snapshot.matchedCount).toBe(4);
    expect([...snapshot.edgeSpeeds.values()].filter((s) => s.closed)).toHaveLength(1);
  });

  it("fails when either file has no reports", async () => {
    const { ctx } = pollContext("2026-12-24T13:20:00Z");
    stubFetch(answers("<rss><channel/></rss>", gml));
    await expect(createSctSource().poll(ctx)).rejects.toThrow(/no reports/);
    stubFetch(answers(rss, "<a/>"));
    await expect(createSctSource().poll(ctx)).rejects.toThrow(/no reports/);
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
    // 210 m and 340 m
    expect(postsBetween([here], 1, 5, [2.0025, 41.027], true)).toBeDefined();
    expect(postsBetween([here], 1, 5, [2.004, 41.027], true)).toBeUndefined();
  });
});
