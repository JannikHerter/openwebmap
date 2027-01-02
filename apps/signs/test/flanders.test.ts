import { distanceM } from "@openwebmap/shared/geo";
import { describe, expect, it } from "vitest";
import { type Board, dayOf, limitOf, registerSigns, type Side } from "../src/flanders.ts";
import { newestPerRoad } from "../src/register.ts";

const ZONE = "4fabb6e064601dfc54170fa5";

describe("limitOf", () => {
  it.each([
    ["C43", "50,Neen", 50, false],
    ["C43", "Neen,50", 50, false],
    ["C43", "70", 70, false],
    ["F4a", "", 30, true],
    ["F4a", "30", 30, true],
    ["F4a", null, 30, true],
    ["ZC43", 'neen,C43,["400","Neen","50"],', 50, true],
    ["ZC43", "ZONE,C43,50", 50, true],
    ["Z", `Neen,30,${ZONE},Begin van de zone`, 30, true],
    ["Z", `Neen,50,${ZONE},Begin van de zone,herhaling`, 50, true],
  ])("%s with %j is %i", (code, parameters, kph, zone) => {
    expect(limitOf(code, parameters)).toEqual({ kph, zone });
  });

  it.each([
    ["Z", `Neen,30,${ZONE},Einde van de zone`],
    ["Z", "4fabb6e064601dfc54170f5d,Begin van de zone"], // no lorries
    ["Z", `Neen,50,${ZONE},3.5,Begin van de zone,UITGEZONDERD PLAATSELIJKE BEDIENING`],
    ["ZC43", 'ja,C43,["400","Neen","50"],'], // the zone's end
    ["ZC43/", 'neen,C43,["400","Neen","50"],'],
    ["C43", "Neen"],
    ["C43", "30,50"],
    ["C43", "50,+3,5t"],
    ["C45", "50"], // the limit's end
    ["F4b", ""],
  ])("%s with %j says nothing for everybody", (code, parameters) => {
    expect(limitOf(code, parameters)).toBeUndefined();
  });
});

describe("dayOf", () => {
  it("reads day/month/year", () => {
    expect(dayOf("03/11/2026")).toBe("2026-11-03T00:00:00.000Z");
    expect(dayOf("31/13/2026")).toBeUndefined();
    expect(dayOf("")).toBeUndefined();
  });
});

describe("registerSigns", () => {
  const board = (over: Partial<Board["properties"]> = {}): Board => ({
    geometry: { coordinates: [105_507.271, 195_090.881] },
    properties: {
      UUID: "e5b033bd-3941-4bc6-80fa-6500634ede97",
      bordcode: "C43",
      parameters: "30",
      datum_plaatsing: "01/12/2026",
      id_aanzicht: 7,
      ...over,
    },
  });
  const side = (over: Partial<Side["properties"]> = {}): Side => ({
    geometry: null,
    properties: { id_aanzicht: 7, hoek: Math.PI / 2, status: "ACTUEEL", ...over },
  });

  it("joins a sign with the side it hangs on", () => {
    const [sign] = registerSigns([board()], [side()]);
    expect(sign).toMatchObject({
      limit: { kph: 30, zone: false },
      lastSeen: "2026-12-01T00:00:00.000Z",
    });
    expect(sign?.facing).toBeCloseTo(90);
    expect(distanceM(sign?.lngLat ?? [0, 0], [3.7336, 51.0641])).toBeLessThan(500);
  });

  it("keeps the direction between 0 and 360", () => {
    expect(registerSigns([board()], [side({ hoek: 5.72 })])[0]?.facing).toBeCloseTo(212.3, 0);
  });

  it("leaves out signs without a direction, a place, or that are gone", () => {
    expect(registerSigns([board()], [])).toEqual([]);
    expect(registerSigns([board()], [side({ hoek: null })])).toEqual([]);
    expect(registerSigns([board()], [side({ status: "GEPLAND" })])).toEqual([]);
    expect(registerSigns([{ ...board(), geometry: null }], [side()])).toEqual([]);
  });

  it("lists the same sign whatever order the register answers in", () => {
    const boards = ["b", "a", "c"].map((UUID) => board({ UUID }));
    const ids = (list: Board[]) => registerSigns(list, [side()]).map((s) => s.id);
    expect(ids(boards)).toEqual(["a", "b", "c"]);
    expect(ids(boards.toReversed())).toEqual(["a", "b", "c"]);
  });

  it("lists the newest sign of a road", () => {
    const signs = registerSigns(
      [board({ parameters: "50", datum_plaatsing: "01/02/2026" }), board()],
      [side()],
    );
    const list = newestPerRoad(
      signs.map((sign) => ({
        wayId: 1,
        names: [],
        zone: false,
        line: [],
        signKph: sign.limit.kph,
        sign,
      })),
    );
    expect(list.map((f) => f.signKph)).toEqual([30]);
  });
});
