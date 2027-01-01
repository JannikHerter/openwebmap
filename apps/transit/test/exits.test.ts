import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import { walkAccess } from "../src/access.ts";
import { type Exit, extraInside, loadStationExits, nearbyExit } from "../src/exits.ts";
import { distanceM } from "../src/geo.ts";
import type { MotisLeg } from "../src/motis.ts";
import { walkSide } from "../src/plan.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

// Starts Python, which can take over 5 s on a busy machine. Same timeout as the scripts
// project in vitest.config.ts.
it("follows directed pathways inside one station, stopping at street exits", {
  timeout: 60_000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-exits-"));
  try {
    writeFileSync(
      join(dir, "stops.txt"),
      `stop_id,location_type,parent_station,stop_desc,stop_lat,stop_lon
platform,0,station,,,
deep,0,station,,52.521,13.4126
hall,3,station,,,
lift,2,station,"Zugang Platz, Aufzug",52.52107,13.412632
track,2,station,Zugang Gl. 81 Süd,52.52107,13.412632
in,2,station,Zugang Rolltreppe,52.52107,13.412632
outside,2,station,Zugang Süd,52.52107,13.412632
other,2,neighbour,Zugang Nord,52.52107,13.412632
far,2,station,Zugang Fern,52.62,13.41
`,
    );
    writeFileSync(
      join(dir, "pathways.txt"),
      `from_stop_id,to_stop_id,is_bidirectional,traversal_time
hall,platform,1,
hall,lift,0,60
hall,track,1,45
in,hall,0,30
lift,outside,1,5
hall,other,1,5
hall,deep,1,120
hall,deep,1,90
hall,far,1,5
`,
    );
    const script = resolve(import.meta.dirname, "../../../scripts/data/transit-exits.py");
    const file = join(dir, "station-exits.json");
    const ways = join(dir, "station-ways.txt");
    const args = ["-I", script, "--ways", ways, `de=${dir}`, "broken=/nowhere"];
    writeFileSync(file, execFileSync("python3", args));
    const exits = await loadStationExits(file);
    expect(exits.get("de_platform")).toEqual([
      // (a part of the way has no time)
      { lat: 52.62, lon: 13.41, label: "Fern" },
      { lat: 52.52107, lon: 13.412632, label: "Platz, Aufzug" },
    ]);
    const at = { lat: 52.52107, lon: 13.412632 };
    expect(exits.get("de_deep")).toEqual([
      { ...at, in: 120 },
      { ...at, label: "Platz, Aufzug", out: 150 },
      { ...at, in: 135, out: 135 },
    ]);
    // for the import, by place: not the platform without one
    expect(readFileSync(ways, "utf8").trim().split("\n")).toEqual([
      "5252100 1341260 5252107 1341263 120 -1 0",
      "5252100 1341260 5252107 1341263 -1 150 0",
      "5252100 1341260 5252107 1341263 135 135 0",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("matches the Alexanderplatz walk near the U5/U8 lift, not a closer door off the path", () => {
  // Simplified DELFI e.V. (CC BY 4.0) exits and OSM walk from platform 3, lat/lon.
  const hall = { lat: 52.52133, lon: 13.411867, label: "Dircksen-/Rathausstraße" };
  const lift = { lat: 52.52107, lon: 13.412632, label: "Alexanderplatz, U5/U8" };
  const walk: Array<[number, number]> = [
    [52.52152, 13.411226],
    [52.52145, 13.411433],
    [52.521273, 13.411737],
    [52.521076, 13.412017],
    [52.520971, 13.412285],
    [52.521064, 13.41259],
    [52.521006, 13.412674],
    [52.521981, 13.413636],
  ];
  expect(nearbyExit([hall, lift], walk)).toBe(lift.label);
  expect(nearbyExit([hall], walk)).toBeUndefined();
  // A straight connector from a stop to the network is not a routed path.
  expect(nearbyExit([lift], walk.slice(-3))).toBeUndefined();
  expect(nearbyExit([lift, { ...lift, label: "Stairs" }], walk)).toBeUndefined();
});

// Two metro stations 100 m apart on a line north, a tram stop between them, and two entrances.
it("estimates the way to a metro without times from the entrances on the map", {
  timeout: 60_000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-entrances-"));
  const csv = (name: string, text: string) => writeFileSync(join(dir, name), text);
  try {
    csv(
      "stops.txt",
      `stop_id,location_type,parent_station,stop_lat,stop_lon
a1,0,a,52.5,13.4
a2,0,a,52.5016,13.4
b1,0,,52.5009,13.4
given,0,c,52.5,13.4
door,2,c,52.5,13.4
tram,0,,52.5,13.4
`,
    );
    csv("routes.txt", "route_id,route_type\nu,1\nt,0\n");
    csv("trips.txt", "route_id,trip_id\nu,u1\nt,t1\n");
    csv("stop_times.txt", "trip_id,stop_id\nu1,a1\nu1,a2\nu1,b1\nu1,given\nt1,tram\n");
    csv(
      "pathways.txt",
      "from_stop_id,to_stop_id,is_bidirectional,traversal_time\ndoor,given,1,90\n",
    );
    // one at a1, one too far from everything
    csv("entrances.json", "[[52.5,13.4],[52.6,13.4]]");
    const script = resolve(import.meta.dirname, "../../../scripts/data/transit-exits.py");
    const ways = join(dir, "ways.txt");
    const entrances = ["--entrances", join(dir, "entrances.json")];
    const args = ["-I", script, "--ways", ways, ...entrances, `x=${dir}`];
    const exits = JSON.parse(execFileSync("python3", args, { encoding: "utf8" }));
    const at = { lat: 52.5, lon: 13.4 };
    expect(exits).toEqual({
      x_given: [{ ...at, in: 90, out: 90 }],
      x_a1: [{ ...at, in: 45, out: 45 }],
      // (178 m away, but the same station. b1 is nearer, and another one)
      x_a2: [{ ...at, in: 193, out: 193 }],
    });
    expect(readFileSync(ways, "utf8")).toContain("5250160 1340000 5250000 1340000 193 193 1\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("the way inside a station", () => {
  const O = { lat: 52.5, lon: 13.4 };
  // the platform is right below O's street, its exits are 200 m away and 400 m away
  const platform = { stopId: "p", name: "U", ...offset(O, 0, 60), modes: ["SUBWAY"] };
  const bus = { stopId: "b", name: "Bus", ...offset(O, 0, 60), modes: ["BUS"] };
  const near: Exit = { ...offset(O, 0, 200), label: "Nord", in: 300, out: 90 };
  const far: Exit = { ...offset(O, 0, 400), in: 30, out: 240 };
  const access = (reverse: boolean, exits?: Exit[]) =>
    walkAccess(
      new FakeMotis([platform, bus], () => ({ direct: [], itineraries: [] })).asMotis(),
      new FakeValhalla([platform, bus, near, far]),
      O,
      900,
      reverse,
      undefined,
      "pedestrian",
      exits &&
        new Map([
          ["p", exits],
          ["b", exits],
        ]),
    );
  const seconds = async (reverse: boolean, exits?: Exit[]) =>
    (await access(reverse, exits))?.stops.get("p")?.timeS;

  const time = "2027-01-12T09:00:00Z";
  const walkLeg: MotisLeg = {
    mode: "WALK",
    from: platform,
    to: { name: "END", ...O },
    duration: 600,
    startTime: time,
    endTime: time,
    scheduledStartTime: time,
    scheduledEndTime: time,
    realTime: false,
    legGeometry: { points: "", precision: 6, length: 0 },
  };

  it("leads through the exit that is quickest in that direction, never to a bus stop", async () => {
    // in: 400 m to the far exit, and from there at least the straight 340 m to the platform
    expect(await seconds(false, [near, far])).toBeCloseTo(200 / 1.2 + 300, -1);
    expect(await seconds(false, [far])).toBeCloseTo((400 + 340) / 1.2, -1);
    expect(await seconds(true, [near, far])).toBeCloseTo((200 + 140) / 1.2, -1);
    expect((await access(false, [near]))?.stops.get("b")?.timeS).toBeCloseTo(60 / 1.2, -1);
  });

  it("is as before without times, and too far when no exit is in reach", async () => {
    expect(await seconds(false)).toBeCloseTo(60 / 1.2, -1);
    expect(await seconds(false, [{ ...near, in: undefined }])).toBeCloseTo(60 / 1.2, -1);
    expect(await seconds(false, [{ ...near, in: 800 }])).toBeUndefined();
  });

  it("draws the walk through the exit and names it at the end of a trip", async () => {
    const walk = await access(true, [near]);
    const [leg] = (await walkSide(walk, new Map([["p", [near]]])).legsFor(walkLeg)) ?? [];
    expect(leg?.nearbyExit).toBe("Nord");
    expect(leg?.distance).toBe(Math.round(distanceM(O, near) + distanceM(near, platform)));
    const points = decodePolyline(leg?.legGeometry.points ?? "", 6);
    expect(points).toHaveLength(3);
    expect(points[1]?.[0]).toBeCloseTo(near.lon, 5);
  });

  it("doesn't name another exit that the walk passes", async () => {
    const v = new FakeValhalla([platform, far]);
    v.streetM = 50;
    const exits = new Map([["p", [{ ...near, out: 800 }, far]]]);
    const motis = new FakeMotis([platform], () => ({ direct: [], itineraries: [] })).asMotis();
    const walk = await walkAccess(motis, v, O, 900, true, undefined, "pedestrian", exits);
    const [leg] = (await walkSide(walk, exits).legsFor(walkLeg)) ?? [];
    expect(walk?.stops.get("p")?.exit).toBe(far);
    expect(leg?.nearbyExit).toBeUndefined();
  });

  it("counts for a way that was found without the exits", () => {
    const exits = new Map([
      ["p", [near]],
      ["b", [near]],
    ]);
    // at the exit: 300 s instead of the straight 140 m
    expect(extraInside(near, platform, exits, false, 1.2)).toBeCloseTo(300 - 140 / 1.2, 0);
    expect(extraInside(near, bus, exits, false, 1.2)).toBe(0);
    expect(extraInside(near, platform, undefined, false, 1.2)).toBe(0);
  });
});
