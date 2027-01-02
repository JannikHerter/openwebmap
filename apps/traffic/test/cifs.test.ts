import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CifsIncident,
  createCharenteMaritimeSource,
  createZagrebSource,
  parseCifs,
} from "../src/sources/cifs.ts";
import { type Site, siteItems } from "../src/sources/sites.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const NOW = Date.parse("2026-12-25T12:00:00Z");

/** What the router does with each incident. */
function effects(source: "zagreb" | "charente-maritime", sites: Site[], now = NOW) {
  return Object.fromEntries(
    siteItems(source, sites, now).map(({ event, closure }) => [
      event.id.slice(source.length + 1),
      closure ?? (event.routable ? "later" : `shown as ${event.kind}`),
    ]),
  );
}

const parse = (...incidents: CifsIncident[]) => parseCifs(Buffer.from(JSON.stringify(incidents)));
const closed: CifsIncident = {
  id: "7",
  type: "ROAD_CLOSED",
  street: "Rue Principale",
  direction: "BOTH_DIRECTIONS",
  polyline: "45.60 -0.80 45.601 -0.80",
  starttime: "2026-12-01T06:00:00+01:00",
  endtime: "2027-01-31T22:00:00+01:00",
  updatetime: "2026-12-01T01:00:00+01:00",
};

afterEach(() => vi.unstubAllGlobals());

describe("Zagreb", () => {
  const sites = parseCifs(fixture("zagreb.json"));

  it("closes the city's closed roads, with ids that stay the same", () => {
    expect(effects("zagreb", sites)).toEqual({
      "Velika-cesta-2026-11-07T07-00-00-00-00": "hard",
      "Velika-cesta-2026-11-07T07-00-00-00-00~2": "hard",
      "Strmečka-cesta-2026-11-19T07-22-00-00-00": "hard",
      "Ivanjorečka-cesta-2026-11-24T07-00-00-00-00": "hard",
      "Sajmišna-cesta-2026-11-27T14-00-00-00-00": "hard",
      "Horvaćanska-cesta-2026-11-30T07-22-00-00-00": "hard",
      "Bijenik-2026-12-05T03-00-00-00-00": "hard",
    });
  });

  it("gives the event the street, the cause and the times", () => {
    const [item] = siteItems("zagreb", sites, NOW);
    expect(item?.event).toMatchObject({
      measure: "roadClosed",
      cause: "constructionWork",
      description: ["Velika cesta"],
      startsAt: "2026-11-07T07:00:00.000Z",
      endsAt: "2027-03-29T18:00:00.000Z",
    });
    // "lat lon lat lon"
    const [lon, lat] = (item?.lines[0] ?? [])[0] ?? [];
    expect(lon).toBeCloseTo(16.0025, 4);
    expect(lat).toBeCloseTo(45.7376, 4);
  });

  it("opens a road when its time is over", () => {
    const after = Date.parse("2027-01-01T00:00:00Z");
    expect(effects("zagreb", sites, after)).not.toHaveProperty(
      "Strmečka-cesta-2026-11-19T07-22-00-00-00",
    );
  });
});

describe("Charente-Maritime", () => {
  const sites = parseCifs(fixture("charente-maritime.json"));

  it("closes the department's closed roads", () => {
    expect(effects("charente-maritime", sites)).toEqual({
      // 1468_1 is the same closure once more
      "1470_1": "hard",
      "1516_1": "hard",
      "1522_1": "hard",
      "1522_2": "hard",
      "1452_1": "hard",
      "1567_2": "hard",
      // cables along 1.6 km
      "1604_1": "soft",
      // phases 1 and 2 of one site, with the same dates
      "1541_2": "soft",
      "1540_1": "soft",
      // starts in January
      "1626_1": "later",
      // HAZARD, with works in the text
      "1593_1": "shown as roadworks",
    });
  });

  it("reads the road's number", () => {
    const road = (street: string) => parse({ ...closed, street })[0]?.road;
    expect(road("D243")).toBe("D243");
    expect(road("D212e2")).toBe("D212E2");
    // a slip road: the title must not say that the D735 is closed
    expect(road("D735eb1")).toBeUndefined();
    expect(road("Rue de Saintonge")).toBeUndefined();
  });
});

describe("CIFS", () => {
  const closes = (i: CifsIncident) => parse({ ...closed, ...i })[0]?.closes;

  it("closes a road only when the record is clear", () => {
    expect(closes({})).toBe("hard");
    expect(closes({ type: "HAZARD" })).toBe("none");
    for (const direction of [undefined, "UNKNOWN", "one_direction", ""])
      expect(closes({ direction })).toBe("none");
    expect(closes({ direction: "ONE_DIRECTION" })).toBe("hard");
    for (const starttime of [undefined, "", "demain"]) expect(closes({ starttime })).toBe("none");
    expect(closes({ endtime: undefined })).toBe("none");
    expect(closes({ schedule: { everyday: "20:00-06:00" } })).toBe("none");
  });

  it("closes only the line's direction for ONE_DIRECTION", () => {
    const [item] = siteItems("zagreb", parse({ ...closed, direction: "ONE_DIRECTION" }), NOW);
    expect(item).toMatchObject({ oneWay: true, closure: "hard" });
  });

  it("leaves out a line it can't read", () => {
    const ids = (polyline?: string) =>
      parse({ ...closed, polyline }, { ...closed, id: "good" }).map((s) => s.id);
    expect(ids("45.6 -0.8 x 45.7 -0.8")).toEqual(["good"]);
    expect(ids(undefined)).toEqual(["good"]);
    // one number missing: the rest would be read as "lon lat"
    expect(ids("45.60 -0.80 45.601 45.602 -0.80")).toEqual(["good"]);
    expect(() => parseCifs(Buffer.from('{"error":"gone"}'))).toThrow("no incidents");
  });

  it("skips a malformed record, not the file", () => {
    const bad = [
      { ...closed, street: 12 },
      { ...closed, polyline: [45.6, -0.8] },
      { ...closed, description: { fr: "Travaux" } },
      null,
      "x",
      { incident: null },
    ];
    const good = { ...closed, id: "good", description: null };
    const body = Buffer.from(JSON.stringify([...bad, good]));
    expect(parseCifs(body).map((s) => s.id)).toEqual(["good"]);
  });

  it("fails for a file in which no record can be read", () => {
    const { polyline: line, ...renamed } = closed;
    const jam = { ...closed, type: "JAM" };
    const body = (...list: unknown[]) => Buffer.from(JSON.stringify(list));
    expect(() => parseCifs(body({ ...renamed, line }, null, jam))).toThrow("none of 2 incidents");
    // nothing is closed, or drivers' reports only
    expect(parseCifs(body())).toEqual([]);
    expect(parseCifs(body(jam))).toEqual([]);
  });

  it("takes a number as an id", () => {
    const body = Buffer.from(JSON.stringify([{ ...closed, id: 7 }]));
    expect(parseCifs(body)).toEqual(parse(closed));
  });

  it("tells works, hazards and what drivers report apart", () => {
    const kind = (i: CifsIncident) => parse({ ...closed, ...i })[0]?.kind;
    // (a collapsed roof, 1633_1)
    expect(kind({ type: "HAZARD", description: "Effondrement de toiture" })).toBe("hazard");
    expect(kind({ type: "HAZARD", description: "Travaux sur ouvrage d'art" })).toBe("roadworks");
    expect(kind({ type: "HAZARD", subtype: "HAZARD_ON_ROAD_CONSTRUCTION" })).toBe("roadworks");
    expect(kind({ type: "ACCIDENT" })).toBe("accident");
    for (const type of ["JAM", "POLICE", "CHIT_CHAT"]) expect(kind({ type })).toBeUndefined();
  });

  it("goes by the road's number or the street's name", () => {
    const road = (street: string) =>
      siteItems("charente-maritime", parse({ ...closed, street }), NOW)[0]?.road;
    expect(road("D225e2")).toEqual({ number: "D225E2" });
    // a slip road: no name of a street, and the map may not number it
    expect(road("D735eb1")).toEqual({});
    expect(road("Rue de la Barbotière")).toEqual({ text: "Rue de la Barbotière" });
    expect(siteItems("zagreb", parseCifs(fixture("zagreb.json")), NOW)[0]?.road).toEqual({
      text: "Velika cesta",
    });
  });

  it("fails a poll of a department file that stopped", async () => {
    stubFetch(() => new Response(new Uint8Array(fixture("charente-maritime.json"))));
    const { ctx } = pollContext("2027-01-20T12:00:00Z");
    await expect(createCharenteMaritimeSource().poll(ctx)).rejects.toThrow("nothing new");
  });

  it("fails a poll of Zagreb's undated file by the time it was written", async () => {
    const poll = (now: string, headers: Record<string, string>) => {
      stubFetch(() => new Response(new Uint8Array(fixture("zagreb.json")), { headers }));
      return createZagrebSource().poll(pollContext(now).ctx);
    };
    const written = { "last-modified": "Fri, 25 Dec 2026 08:07:25 GMT" };
    const snapshot = await poll("2026-12-25T08:10:21Z", written);
    expect(snapshot.dataAt).toBe(Date.parse("2026-12-25T08:07:25Z"));
    expect((await poll("2026-12-26T07:00:00Z", written)).itemCount).toBeGreaterThan(0);
    await expect(poll("2026-12-26T09:00:00Z", written)).rejects.toThrow("last written");
    // without the header nobody knows
    stubFetch(() => new Response(new Uint8Array(fixture("zagreb.json"))));
    const { ctx, logs } = pollContext("2027-01-20T12:00:00Z");
    const source = createZagrebSource();
    const undated = await source.poll(ctx);
    expect(undated.itemCount).toBeGreaterThan(0);
    expect(undated.dataAt).toBeUndefined();
    await source.poll(ctx);
    expect(logs.filter((l) => l.includes("no date"))).toHaveLength(1);
  });
});
