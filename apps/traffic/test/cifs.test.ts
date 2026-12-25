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

  it("opens a road when its time is over, also if the file stops", () => {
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
      // HAZARD
      "1593_1": "shown as roadworks",
    });
  });

  it("reads the road's number", () => {
    const road = (street: string) => parse({ ...closed, street })[0]?.road;
    expect(road("D243")).toBe("D243");
    expect(road("D212e2")).toBe("D212E2");
    expect(road("D735eb1")).toBe("D735");
    expect(road("Rue de Saintonge")).toBeUndefined();
  });
});

describe("CIFS", () => {
  const closes = (i: CifsIncident) => parse({ ...closed, ...i })[0]?.closes;

  it("closes a road only when the record is clear", () => {
    expect(closes({})).toBe("hard");
    expect(closes({ type: "HAZARD" })).toBe("none");
    expect(closes({ direction: undefined })).toBe("none");
    expect(closes({ endtime: undefined })).toBe("none");
    expect(closes({ schedule: { everyday: "20:00-06:00" } })).toBe("none");
  });

  it("closes only the line's direction for ONE_DIRECTION", () => {
    const [item] = siteItems("zagreb", parse({ ...closed, direction: "ONE_DIRECTION" }), NOW);
    expect(item).toMatchObject({ oneWay: true, closure: "hard" });
  });

  it("leaves out a line it can't read", () => {
    expect(parse({ ...closed, polyline: "45.6 -0.8 x 45.7 -0.8" })).toEqual([]);
    expect(parse({ ...closed, polyline: undefined })).toEqual([]);
    expect(() => parseCifs(Buffer.from('{"error":"gone"}'))).toThrow("no incidents");
  });

  it("fails a poll of a department file that stopped, not of Zagreb's undated one", async () => {
    stubFetch((url) =>
      url.includes("zagreb")
        ? new Response(new Uint8Array(fixture("zagreb.json")))
        : new Response(new Uint8Array(fixture("charente-maritime.json"))),
    );
    const { ctx } = pollContext("2027-01-20T12:00:00Z");
    await expect(createCharenteMaritimeSource().poll(ctx)).rejects.toThrow("nothing new");
    expect((await createZagrebSource().poll(ctx)).itemCount).toBeGreaterThan(0);
  });
});
