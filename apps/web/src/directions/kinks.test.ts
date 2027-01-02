import { encodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, expect, it, vi } from "vitest";
import { withoutKinks } from "./kinks.ts";
import { DEFAULT_ROUTE_OPTIONS, fetchLiveRoute, type ValhallaManeuver } from "./valhalla.ts";

afterEach(() => vi.unstubAllGlobals());

/**
 * The router's answer where the L 275 meets the B 32 in Gammertingen: 6 m before the turn right,
 * where another street begins, the road bends left.
 */
const STAY = "Links abbiegen um auf L 275 zu bleiben.";
const RIGHT = "In Richtung Tübingen nach Rechts abbiegen.";
const road: ValhallaManeuver = {
  type: 1,
  instruction: "Auf L 275 Richtung Westen fahren.",
  verbal_pre_transition_instruction: "Auf L 275 Richtung Westen fahren.",
  street_names: ["L 275"],
  bearing_after: 272,
  length: 2.637,
  time: 204,
  begin_shape_index: 0,
  end_shape_index: 1,
};
const bend: ValhallaManeuver = {
  type: 15,
  instruction: STAY,
  verbal_transition_alert_instruction: STAY,
  verbal_pre_transition_instruction: `${STAY} Dann ${RIGHT}`,
  verbal_multi_cue: true,
  street_names: ["L 275"],
  bearing_before: 295,
  bearing_after: 244,
  length: 0.006,
  time: 1,
  begin_shape_index: 1,
  end_shape_index: 2,
};
const turn: ValhallaManeuver = {
  type: 10,
  instruction: RIGHT,
  verbal_transition_alert_instruction: RIGHT,
  verbal_pre_transition_instruction: RIGHT,
  street_names: ["Sigmaringer Straße", "B 32"],
  bearing_before: 244,
  bearing_after: 325,
  length: 0.219,
  time: 16,
  begin_shape_index: 2,
  end_shape_index: 3,
};
const arrive: ValhallaManeuver = {
  type: 4,
  instruction: "Ziel",
  length: 0,
  time: 0,
  begin_shape_index: 3,
  end_shape_index: 3,
};
const types = (...turns: ValhallaManeuver[]) => withoutKinks(turns).map((m) => m.type);

it("says only the turn right where the road bends left just before the junction", async () => {
  const shape = encodePolyline(
    [
      [9.249324, 48.240797],
      [9.224691, 48.24478],
      [9.224614, 48.244755],
      [9.222795, 48.246299],
    ],
    6,
  );
  vi.stubGlobal("fetch", async (input: string) =>
    input.endsWith("/route")
      ? Response.json({
          trip: {
            legs: [{ shape, maneuvers: [road, bend, turn, arrive] }],
            summary: { length: 2.862, time: 221 },
          },
        })
      : Response.json({ features: [] }),
  );
  const ends: [number, number][] = [
    [9.249324, 48.240797],
    [9.222795, 48.246299],
  ];
  const drive = await fetchLiveRoute(ends, "auto", DEFAULT_ROUTE_OPTIONS);
  expect(drive.maneuvers.map((m) => m.type)).toEqual([1, 10, 4]);
  // the bend belongs to the road before it, so nothing is missing in between
  expect(drive.maneuvers[0]).toMatchObject({ endShapeIndex: 2, timeS: 205 });
  expect(drive.maneuvers[0]?.lengthM).toBeCloseTo(2643);
  expect(drive.maneuvers[1]).toMatchObject({ beginShapeIndex: 2, instruction: RIGHT });
  // somebody on foot sees the bend
  const walk = await fetchLiveRoute(ends, "pedestrian", DEFAULT_ROUTE_OPTIONS);
  expect(walk.maneuvers.map((m) => m.type)).toEqual([1, 15, 10, 4]);
});

it("names the real turn when the one before already speaks of the next", () => {
  const before = {
    ...road,
    verbal_multi_cue: true,
    verbal_pre_transition_instruction: `Rechts abbiegen. Dann, in 50 Meter, ${STAY}`,
  };
  expect(withoutKinks([before, bend, turn])[0]?.verbal_pre_transition_instruction).toBe(
    `Rechts abbiegen. Dann, in 50 Meter, ${RIGHT}`,
  );
  // a sentence that can't be corrected would still send people left
  const other = { ...before, verbal_pre_transition_instruction: "Rechts, dann links." };
  expect(types(other, bend, turn)).toEqual([1, 15, 10]);
});

it("works the same to the other side, across north and without street names", () => {
  const right = { ...bend, type: 9, bearing_before: 10, bearing_after: 60 };
  const left = { ...turn, type: 14, bearing_after: 320 };
  expect(types(road, right, left)).toEqual([1, 14]);
  const unnamed = { street_names: undefined };
  expect(types({ ...road, ...unnamed }, { ...bend, ...unnamed }, turn)).toEqual([1, 10]);
});

it("keeps both turns where a driver makes both", () => {
  const kept = (b: Partial<ValhallaManeuver>, t: Partial<ValhallaManeuver> = {}) =>
    expect(types(road, { ...bend, ...b }, { ...turn, ...t })).toHaveLength(3);
  kept({ length: 0.011 });
  // left onto the main road and right off it again
  kept({ street_names: ["B 32"] });
  kept({ street_names: ["L 275", "B 32"] });
  kept({ street_names: undefined });
  // straight on across it
  kept({}, { bearing_after: 314 });
  kept({}, { type: 15, bearing_after: 200 });
  kept({}, { type: 26 });
  kept({ bearing_before: undefined });
});
