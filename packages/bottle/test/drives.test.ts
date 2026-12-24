import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { beforeAll, expect, test } from "vitest";
import { KINDS } from "../src/drives/kinds.ts";
import { cumulative } from "../src/drives/path.ts";
import { type Drive, drive } from "../src/drives.ts";
import { type Spot, spotOf } from "../src/world/roads.ts";
import { project } from "../src/world/router.ts";

interface Fix {
  t: number;
  at: Position;
  speed?: number;
  accuracy: number;
  bearing?: number;
  truth: { at: Position; onRoute: boolean; alongM?: number };
}
interface Answer {
  t: number;
  route: { shape: Position[]; maneuvers: Array<{ stop?: number }> };
  waypoints: Position[];
}

const kinds = Object.keys(KINDS);
const drives = new Map<string, Drive>();
beforeAll(async () => {
  for (let seed = 1; seed <= kinds.length; seed++) {
    const made = await drive(seed);
    drives.set(made.kind, made);
  }
  // seconds, but many on a busy machine
}, 180_000);

const fixesOf = ({ lines }: Drive) => lines.slice(1).filter((l) => "at" in l) as Fix[];
const answersOf = ({ lines }: Drive) => lines.slice(1).filter((l) => "route" in l) as Answer[];
const shown = ({ lines }: Drive) => lines[0] as Answer;
/** Pairs of positions one after the other. */
const steps = (d: Drive) => {
  const all = fixesOf(d);
  return all.slice(1).map((b, i): [Fix, Fix] => [all[i] as Fix, b]);
};
const of = (kind: string) => drives.get(kind) as Drive;

test("one seed after the other gives every kind", () => {
  expect([...drives.keys()]).toEqual(kinds);
});

test("the same seed gives the same bytes", async () => {
  for (const kind of ["missed-turn", "frontage-off-route"]) {
    const again = await drive(kinds.indexOf(kind) + 1);
    expect(JSON.stringify(again.lines)).toBe(JSON.stringify(of(kind).lines));
  }
});

test("times rise, over 10 to 30 minutes", () => {
  for (const { name, lines } of drives.values()) {
    const times = lines.slice(1).map((l) => (l as Fix).t);
    expect(
      times.every((t, i) => i === 0 || t > (times[i - 1] as number)),
      name,
    ).toBe(true);
    expect(times.at(-1), name).toBeGreaterThan(590_000);
    expect(times.at(-1), name).toBeLessThan(1_800_000);
  }
});

test("the truth lies on a road, except in a yard", () => {
  for (const d of drives.values()) {
    const { nodes, ways } = d.roads;
    const shapes = ways.map((w) => w.nodes.map((n) => nodes[n] as Spot));
    const off = fixesOf(d).filter(({ truth }) => {
      const spot = spotOf(truth.at);
      return !shapes.some((shape) => project(shape, spot).distanceM < 1);
    });
    if (d.kind === "yard") expect(off.every((f) => !f.truth.onRoute)).toBe(true);
    else expect(off, d.name).toEqual([]);
  }
});

test("alongM is where the truth is on the route, and moves as fast as the car", () => {
  for (const d of drives.values()) {
    const { shape } = shown(d).route;
    const cum = cumulative(shape);
    for (const { truth } of fixesOf(d)) {
      expect(truth.onRoute).toBe(truth.alongM !== undefined);
      if (truth.alongM === undefined) continue;
      const alongM = truth.alongM;
      const i = Math.max(
        1,
        cum.findIndex((c) => c >= alongM - 0.05),
      );
      const [a, b] = [shape[i - 1], shape[i]] as [Position, Position];
      const share =
        (alongM - (cum[i - 1] as number)) / ((cum[i] as number) - (cum[i - 1] as number));
      const there: Position = [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
      expect(distanceM(there, truth.at), `${d.name} at ${alongM}`).toBeLessThan(0.5);
    }
    for (const [a, b] of steps(d)) {
      if (a.truth.alongM === undefined || b.truth.alongM === undefined) continue;
      const seconds = (b.t - a.t) / 1000 + 0.1;
      expect(Math.abs(b.truth.alongM - a.truth.alongM), d.name).toBeLessThan(45 * seconds);
    }
  }
});

test("a phone sends what a phone sends", () => {
  const all = [...drives.values()].flatMap(fixesOf);
  const errors = all.map((f) => ({ ...f, error: distanceM(f.at, f.truth.at) }));
  expect(errors.filter((f) => f.accuracy < 50).every((f) => f.error < 36)).toBe(true);
  const coarse = all.filter((f) => f.accuracy >= 60);
  expect(coarse.length).toBeGreaterThan(20);
  expect(coarse.length).toBeLessThan(all.length / 50);
  expect(coarse.every((f) => f.accuracy <= 150)).toBe(true);
  expect(all.filter((f) => f.speed === 0).every((f) => f.bearing === undefined)).toBe(true);
  // an error lasts: from one second to the next it changes far less than it is
  const drift = fixesOf(of("jam")).filter((f) => f.accuracy < 50);
  const east = (f: Fix) => spotOf(f.at)[0] - spotOf(f.truth.at)[0];
  const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
  const change = sum(drift.slice(1).map((f, i) => (east(f) - east(drift[i] as Fix)) ** 2));
  expect(change).toBeLessThan(sum(drift.map((f) => east(f) ** 2)) / 2);
});

test("each kind has what it is named for", () => {
  const leaves = (d: Drive) =>
    steps(d).filter(([a, b]) => a.truth.onRoute && !b.truth.onRoute).length;
  const goesBack = (d: Drive) =>
    steps(d).some(([a, b]) => (b.truth.alongM ?? 0) < (a.truth.alongM ?? 0) - 1 && b.truth.onRoute);
  for (const kind of ["missed-turn", "missed-exit", "detour", "yard", "frontage-off-route"]) {
    expect(leaves(of(kind)), kind).toBeGreaterThan(0);
    expect(answersOf(of(kind)).length, kind).toBeGreaterThan(3);
  }
  for (const kind of ["plain-motorway", "out-and-back", "car-park", "frontage-route", "lights"])
    expect(leaves(of(kind)), kind).toBe(0);
  for (const kind of ["detour", "yard"]) expect(fixesOf(of(kind)).at(-1)?.truth.onRoute).toBe(true);
  for (const kind of ["turns-round", "turns-before-stop"])
    expect(goesBack(of(kind)), kind).toBe(true);
  expect(leaves(of("past-destination"))).toBe(1);

  const longest = Math.max(...steps(of("tunnel")).map(([a, b]) => b.t - a.t));
  expect(longest).toBeGreaterThan(20_000);
  expect(longest).toBeLessThan(95_000);

  // the router stops twice on the road out and back: before and after one place it is the same road
  const { shape, maneuvers } = shown(of("out-and-back")).route;
  expect(maneuvers.filter((m) => m.stop).map((m) => m.stop)).toEqual([1]);
  expect(new Set(shape.map(String)).size).toBeLessThan(shape.length);
  const [, one, other] = shown(of("close-stops")).waypoints as [Position, Position, Position];
  expect(distanceM(one, other)).toBeLessThan(130);
  const [, bank, across] = shown(of("across-river")).waypoints as [Position, Position, Position];
  expect(distanceM(bank, across)).toBeLessThan(200);
  // hundreds of metres beside the motorway, too near for an app to be sure
  const near = fixesOf(of("frontage-off-route")).filter(({ truth }) => {
    const line = shown(of("frontage-off-route")).route.shape.map(spotOf);
    return !truth.onRoute && project(line, spotOf(truth.at)).distanceM < 50;
  });
  expect(near.length).toBeGreaterThan(100);
});
