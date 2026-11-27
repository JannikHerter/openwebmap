import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { parseDatex3Record } from "../src/datex3.ts";
import { Matcher } from "../src/matcher.ts";
import {
  type BridgeOpening,
  bridgeEdges,
  classifyBridge,
  placeBridges,
} from "../src/sources/ndw-bridges.ts";
import { emptySnapshot } from "../src/sources/types.ts";
import type { LocatedEdge, ValhallaClient } from "../src/valhalla.ts";
import { streamRecords, type XmlNode } from "../src/xml.ts";

const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);
/** Time of the fixture (publicationTime 2026-11-27T13:52:00Z). */
const NOW = Date.parse("2026-11-27T13:52:30Z");

/** Real `/locate` answers (radius 30 m, auto) of the local graph, by RIS-index bridge code. */
const located = JSON.parse(readFileSync(fixture("ndw-bridges-locate.json"), "utf8")) as Record<
  string,
  LocatedEdge[]
>;

async function nodes(xml = readFileSync(fixture("ndw-bridges.xml"), "utf8")): Promise<XmlNode[]> {
  const out: XmlNode[] = [];
  async function* text() {
    yield xml;
  }
  await streamRecords(text(), "situationRecord", (n) => out.push(n));
  return out;
}

async function openings(xml?: string, now = NOW): Promise<BridgeOpening[]> {
  return (await nodes(xml))
    .map((n) => parseDatex3Record(n, { now }))
    .map((r) => r && classifyBridge(r, now))
    .filter((o): o is BridgeOpening => !!o);
}

const ways = (edges: LocatedEdge[]) =>
  [...new Set(edges.map((e) => e.wayId))].sort((a, b) => a - b);

describe("NDW bridge openings (DATEX II v3)", () => {
  it("reads type, subtype, probability, operator status and the RIS code", async () => {
    const [first] = (await nodes()).map((n) => parseDatex3Record(n, { now: NOW }));
    expect(first).toMatchObject({
      type: "GeneralNetworkManagement",
      subtype: "bridgeSwingInOperation",
      probability: "certain",
      actionStatus: "implemented",
      locationCode: "NLLRU002120533900259",
      point: [4.669693, 52.230625],
      active: true,
    });
  });

  it("keeps only bridge openings, as closures with the bridgeOpen measure", async () => {
    const all = await openings();
    // 8 records: 6 bridges, a vehicle obstruction and a road closure (other feeds' business)
    expect(all).toHaveLength(6);
    const [leimuiden] = all;
    expect(leimuiden?.event).toMatchObject({
      id: "ndw-bridges:BMS01_NLLRU002120533900259_770749704_01",
      source: "ndw-bridges",
      kind: "closure",
      measure: "bridgeOpen",
      title: "Brug open",
      active: true,
      blocking: true,
      startsAt: "2026-11-27T13:46:19.775623231Z",
      geometry: { type: "Point", coordinates: [4.669693, 52.230625] },
    });
    // "beingImplemented" (Terneuzen): the bridge is opening, the road is closed already
    expect(all.find((o) => o.event.id.includes("NLTNZ130B20497600005"))?.event.blocking).toBe(true);
  });

  it("penalizes instead of closing when a record has been open for hours", async () => {
    // Uithoorn: open since 00:11 — likely a leftover, the road must stay routable
    const uithoorn = (await openings()).find((o) => o.event.id.includes("NLUIT"));
    expect(uithoorn?.event.blocking).toBe(false);
    expect(uithoorn?.event.penalized).toBe(true);
  });

  it("ignores planned, ended and suspended openings", async () => {
    const xml = readFileSync(fixture("ndw-bridges.xml"), "utf8");
    const count = async (from: string, to: string) =>
      (await openings(xml.replaceAll(from, to))).length;
    expect(
      await count("<sit:probabilityOfOccurrence>certain", "<sit:probabilityOfOccurrence>riskOf"),
    ).toBe(0);
    expect(
      await count("<sit:operatorActionStatus>implemented", "<sit:operatorActionStatus>terminated"),
    ).toBe(1); // only the "beingImplemented" one is left
    expect(
      await count(
        "</com:overallStartTime>",
        "</com:overallStartTime><com:overallEndTime>2026-11-27T13:50:00Z</com:overallEndTime>",
      ),
    ).toBe(0);
    expect(
      await count("<com:validityStatus>definedByValidityTimeSpec", "<com:validityStatus>suspended"),
    ).toBe(0);
  });
});

describe("bridgeEdges (real /locate answers)", () => {
  const edges = (code: string) => bridgeEdges(located[code] ?? []);

  it("closes both carriageways of a dual-carriageway bridge (N207 Leimuiden)", () => {
    expect(ways(edges("NLLRU002120533900259"))).toEqual([7393810, 22760602]);
  });

  it("closes the movable bridge the point is on, not a flagged fixed bridge nearby", () => {
    // Euvelgunnerbrug (Osloweg, bridge=movable, 0.3 m); the N7 viaduct 27 m away is the only
    // edge Valhalla flags as a bridge, the Hoge Euvelgunnerbrug (N7) 15 m away is another bridge
    expect(ways(edges("NLGRQ000130331500009"))).toEqual([142492375]);
  });

  it("closes both decks of Mathenesserbrug and the A15 Botlekbrug in both directions", () => {
    expect(ways(edges("NLRTM002010545100498"))).toEqual([918231938, 918231943]);
    expect(ways(edges("NLRTM001110888700281"))).toEqual([360144174, 360144177]);
  });

  it("closes both directions of a two-way bridge, and only at the point", () => {
    // Terneuzen, Buitenhaven (two-way): the edges either side of the point, not the next way
    const terneuzen = edges("NLTNZ130B20497600005");
    expect(ways(terneuzen)).toEqual([7614718]);
    expect(terneuzen.map((e) => e.forward).sort()).toEqual([false, true]);
    // Appingedam: Kanaalweg and Woldweg cross side by side (2.4 and 3.3 m)
    expect(ways(edges("NLAPP000600353100068"))).toEqual([6353878, 51426488]);
    // Den Oever/Waardbrug: point on the junction of two bridge ways — one is enough
    expect(ways(edges("NLANP002450516300181"))).toHaveLength(1);
  });

  it("leaves a bridge without a road nearby unmatched (rail or cycle bridges)", () => {
    expect(edges("NLUIT002200482400218")).toEqual([]);
    expect(bridgeEdges([])).toEqual([]);
  });
});

describe("placeBridges", () => {
  it("closes the edges, names the road and reports unmatched bridges", async () => {
    const all = await openings();
    const snapshot = emptySnapshot();
    const locator = {
      async locate([lon, lat]: Position) {
        const code = Object.keys(located).find((c) =>
          all.some((o) => o.event.id.includes(c) && o.point[0] === lon && o.point[1] === lat),
        );
        return code ? (located[code] ?? []) : [];
      },
    };
    expect(await placeBridges(all, locator, snapshot)).toBe(0);
    const leimuiden = all[0]?.event;
    expect(leimuiden?.road).toBe("N207");
    expect(leimuiden?.title).toBe("Brug open – Leimuiderweg");
    expect(snapshot.edgeSpeeds.get(8006825698272)).toEqual({
      speedKph: 0,
      closed: true,
      origin: leimuiden?.id,
    });
    // Uithoorn: nothing within reach
    expect(snapshot.unmatched).toEqual(["ndw-bridges:BMS01_NLUIT002200482400218_769198984_01"]);
    expect(snapshot.matchedCount).toBe(5);
  });

  it("counts a failed locate as an error and the bridge as unmatched", async () => {
    const all = await openings();
    const snapshot = emptySnapshot();
    const errors = await placeBridges(
      all.slice(0, 1),
      {
        locate: async () => {
          throw new Error("Valhalla down");
        },
      },
      snapshot,
    );
    expect(errors).toBe(1);
    expect(snapshot.unmatched).toHaveLength(1);
    expect(snapshot.edgeSpeeds.size).toBe(0);
  });
});

describe("Matcher.locate cache", () => {
  it("locates a point once per graph build", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-locate-"));
    let calls = 0;
    const answer = located.NLLRU002120533900259 ?? [];
    const valhalla = {
      locate: async () => {
        calls++;
        return answer;
      },
    } as unknown as ValhallaClient;
    const path = join(dir, "cache.sqlite");
    try {
      let matcher = new Matcher(valhalla, path);
      matcher.setGraphVersion("1");
      const point: Position = [4.669693, 52.230625];
      expect(await matcher.locate(point, 30)).toEqual(answer);
      expect(await matcher.locate(point, 30)).toEqual(answer);
      expect(calls).toBe(1);
      matcher.close();
      // kept across restarts…
      matcher = new Matcher(valhalla, path);
      matcher.setGraphVersion("1");
      expect(await matcher.locate(point, 30)).toEqual(answer);
      expect(calls).toBe(1);
      // …but not across a graph rebuild: the edge ids are the old graph's
      matcher.setGraphVersion("2");
      await matcher.locate(point, 30);
      expect(calls).toBe(2);
      matcher.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
