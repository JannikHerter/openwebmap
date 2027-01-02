import { expect, it } from "vitest";
import { walkingChanges } from "../walking-access.ts";

const way = "w1 v3 dV c0 t2014-01-03T11:23:29Z i0 u Thighway=track,access=agricultural Nn1,n2,n3";
const route = "r12 Ttype=route,route=hiking,osmc:symbol=blue:white:blue_dot Mw1@backward";
const nodes = ["n1 T x9.33 y48.04", "n2 T x9.331 y48.04", "n3 T x9.332 y48.04"];

async function changes(line: string, points = nodes) {
  return walkingChanges([...points, line]);
}

it("allows walking on unmarked German tracks and paths, keeping node order and vehicle rules", async () => {
  for (const w of [
    way,
    way.replace("agricultural", "forestry;agricultural"),
    way.replace("agricultural", "agricultural,traffic_sign=DE:250"),
    way.replace("track", "path").replace("agricultural", "forestry,bicycle=no"),
    way.replace("agricultural", "agricultural;forestry,motor_vehicle=private,name=A%20%B"),
  ]) {
    expect(await changes(w)).toEqual([w.replace(" N", ",wheelchair=no,foot=yes N")]);
  }
  expect(await walkingChanges([...nodes, way, route])).toEqual(await changes(way));
});

it("preserves mapped wheelchair access without inferring it from a walking exception", async () => {
  for (const access of ["yes", "limited", "no"]) {
    const mapped = way.replace(" N", `,wheelchair=${access} N`);
    expect(await changes(mapped)).toEqual([mapped.replace(" N", ",foot=yes N")]);
  }
});

it("doesn't let mountain bike difficulty open a newly walkable path to bicycles", async () => {
  const path = way.replace("track", "path").replace(" N", ",surface=gravel,mtb:name=Trail N");
  for (const tag of [
    "mtb:scale=1,mtb:scale:uphill=1",
    "mtb:scale:imba=2",
    "mtb:description=A%20%B",
  ]) {
    const rated = path.replace("Thighway", `T${tag},highway`);
    expect(await changes(rated)).toEqual([path.replace(" N", ",wheelchair=no,foot=yes N")]);
    for (const mode of ["bicycle=yes", "motorcar=destination", "emergency=yes"]) {
      const existing = rated.replace(" N", `,${mode} N`);
      expect(await changes(existing)).toEqual([
        existing.replace(" N", ",wheelchair=no,foot=yes N"),
      ]);
    }
  }
});

it("leaves explicit rules, conflicting signs, non-tracks and other access values alone", async () => {
  for (const tag of [
    "foot=yes",
    "foot=no",
    "foot=private",
    "foot:forward=no",
    "foot:conditional=no",
    "pedestrian=no",
    "hiking=no",
    "informal=yes",
    "obstacle=vegetation",
    "oneway:foot=yes",
    "service=driveway",
    "indoor=yes",
    "military=range",
    "ford=yes",
    "seasonal=yes",
    "access:conditional=no",
    "barrier=gate",
    "smoothness=impassable",
    "construction=yes",
    "area=yes",
    "traffic_sign=DE:237%2c%DE:1026-36",
    "traffic_sign=DE:238",
    "traffic_sign:forward=DE:259",
  ]) {
    expect(await changes(way.replace(" N", `,${tag} N`))).toEqual([]);
  }
  for (const w of [
    way.replace("track", "service"),
    way.replace("access", "vehicle"),
    way.replace("agricultural", "private"),
    way.replace("agricultural", "no"),
  ]) {
    expect(await changes(w)).toEqual([]);
  }
});

it("allows walks through vehicle barriers, leaving each node's own rules intact", async () => {
  for (const tag of ["barrier=lift_gate", "barrier=bollard", "barrier=cycle_barrier,foot=yes"]) {
    expect(
      await changes(
        way,
        nodes.map((n) => n.replace("n2 T ", `n2 T${tag} `)),
      ),
    ).toEqual([way.replace(" N", ",wheelchair=no,foot=yes N")]);
  }
});

it("checks intermediate nodes too, including gates, pedestrian bans and country borders", async () => {
  for (const tag of [
    "foot=no",
    "barrier=gate",
    "barrier=lift_gate,locked=yes",
    "barrier=bollard,foot=no",
    "access=private",
    "traffic_sign=DE:259",
  ]) {
    expect(
      await changes(
        way,
        nodes.map((n) => n.replace("n2 T ", `n2 T${tag} `)),
      ),
    ).toEqual([]);
  }
  expect(await changes(way, nodes.slice(1))).toEqual([]);
  expect(
    await changes(
      way,
      nodes.map((n) => n.replace("x9.331", "x2")),
    ),
  ).toEqual([]);
});
