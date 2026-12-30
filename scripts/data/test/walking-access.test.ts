import { expect, it } from "vitest";
import { walkingCandidates, walkingChanges } from "../walking-access.ts";

const way = "w1 v3 dV c0 t2014-01-03T11:23:29Z i0 u Thighway=track,access=agricultural Nn1,n2,n3";
const route = "r12 Ttype=route,route=hiking,osmc:symbol=blue:white:blue_dot Mw1@backward";
const nodes = ["n1 T x9.33 y48.04", "n2 T x9.331 y48.04", "n3 T x9.332 y48.04"];

async function changes(line: string, relation = route, points = nodes) {
  return walkingChanges(await walkingCandidates([line, relation]), points);
}

it("only adds foot=yes to a marked walk, keeping metadata, node order and vehicle rules", async () => {
  for (const w of [
    way,
    way.replace("track", "path").replace("agricultural", "forestry,bicycle=no"),
    way.replace("agricultural", "agricultural;forestry,motor_vehicle=private,name=A%20%B"),
  ]) {
    expect(await changes(w)).toEqual([w.replace(" N", ",foot=yes N")]);
  }
  expect(
    await changes(way, route.replace("hiking", "foot").replace("@backward", "@")),
  ).toHaveLength(1);
});

it("doesn't let mountain bike difficulty open a newly walkable path to bicycles", async () => {
  const path = way.replace("track", "path").replace(" N", ",surface=gravel,mtb:name=Trail N");
  for (const tag of [
    "mtb:scale=1,mtb:scale:uphill=1",
    "mtb:scale:imba=2",
    "mtb:description=A%20%B",
  ]) {
    const rated = path.replace("Thighway", `T${tag},highway`);
    expect(await changes(rated)).toEqual([path.replace(" N", ",foot=yes N")]);
    const existing = rated.replace(" N", ",bicycle=yes N");
    expect(await changes(existing)).toEqual([existing.replace(" N", ",foot=yes N")]);
  }
});

it("requires a marked walk or a vehicle restriction on the way itself", async () => {
  for (const r of [
    "",
    route.replace("hiking", "bicycle"),
    route.replace("osmc:symbol", "name"),
    route.replace("@backward", "@alternative"),
    route.replace("hiking", "hiking,state=proposed"),
    route.replace("hiking", "hiking,trailblazed=no"),
  ]) {
    expect(await changes(way, r)).toEqual([]);
  }
  for (const sign of ["DE:250%2c%1026-36", "DE:260;DE:1026-38"]) {
    expect(await changes(way.replace(" N", `,traffic_sign=${sign} N`), "")).toHaveLength(1);
    expect(
      await changes(
        way,
        "",
        nodes.map((n) => n.replace(" T ", ` Ttraffic_sign=${sign} `)),
      ),
    ).toEqual([]);
  }
});

it("leaves explicit rules, conflicting signs, non-tracks and other access values alone", async () => {
  for (const tag of [
    "foot=yes",
    "foot=no",
    "foot=private",
    "foot:forward=no",
    "foot:conditional=no",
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

it("keeps a marked walk through vehicle barriers, leaving each node's own rules intact", async () => {
  for (const tag of ["barrier=lift_gate", "barrier=bollard", "barrier=cycle_barrier,foot=yes"]) {
    expect(
      await changes(
        way,
        route.replace("hiking", "hiking,foot=designated"),
        nodes.map((n) => n.replace("n2 T ", `n2 T${tag} `)),
      ),
    ).toEqual([way.replace(" N", ",foot=yes N")]);
  }
  expect(await changes(way, route.replace("hiking", "hiking,foot=no"))).toEqual([]);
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
        route,
        nodes.map((n) => n.replace("n2 T ", `n2 T${tag} `)),
      ),
    ).toEqual([]);
  }
  expect(await changes(way, route, nodes.slice(1))).toEqual([]);
  expect(
    await changes(
      way,
      route,
      nodes.map((n) => n.replace("x9.331", "x2")),
    ),
  ).toEqual([]);
});
