import { beforeAll, expect, test } from "vitest";
import { FAULTS } from "../src/faults.ts";
import { webProgram } from "../src/sim/bundle-web.ts";
import type { Closure, Item, Plan } from "../src/world/plan.ts";
import { type DayResult, day, planOf } from "../src/world/world.ts";

const MIN = 60_000;

/** Seed 1's country for an hour, with one closure that is in force from the 30th minute. */
function anHour(): Plan {
  const plan = planOf(1);
  const start = plan.start + 9 * 60 * MIN;
  const closure: Closure = {
    kind: "closure",
    id: "c0",
    // on the motorway, behind the border
    edges: ["1019/0+", "1020/0+"],
    cut: [0.2, 0.8],
    publisher: "autobahn",
    means: "closed",
    windows: [[start + 30 * MIN, start + 600 * MIN]],
    form: "span",
    shown: [start - 600 * MIN, start + 600 * MIN],
    coarse: false,
    against: false,
    twin: false,
  };
  return { ...plan, start, hours: 1, items: [closure] };
}

test("the web app is built alike in a test and on the command line", async () => {
  const { NODE_ENV } = process.env;
  const here = await webProgram();
  process.env.NODE_ENV = "production";
  try {
    // (a name of its own, or it would be the one in memory)
    const there = await webProgram({ name: "nothing", apply: (_, source) => source });
    expect(there.id).toBe(here.id);
  } finally {
    process.env.NODE_ENV = NODE_ENV;
  }
  expect(here.code).not.toContain("jsxDEV");
}, 180_000);

let good: DayResult;
beforeAll(async () => {
  good = await day(1, { plan: anHour() });
}, 180_000);

test("our traffic service lives through an hour without breaking a rule", () => {
  expect(good.violations).toEqual([]);
  // (and the rules had something to look at)
  expect(good.checks["closed-road-is-closed"]).toBeGreaterThan(5);
});

test("the same hour again is the same to the last event, also from its written form", async () => {
  const again = await day(1, { plan: JSON.parse(JSON.stringify(anHour())) });
  expect(again.fingerprint).toBe(good.fingerprint);
  expect(again.events).toBe(good.events);
});

test("somebody's phone shows the same on a computer in another time zone", async () => {
  const { TZ } = process.env;
  const shown: string[][] = [];
  const plan = anHour();
  const trip = planOf(1).items.find((item) => item.kind === "trip");
  if (trip?.kind !== "trip") throw new Error("nobody drives on day 1");
  plan.hours = 0.2;
  plan.items = [{ ...trip, at: plan.start + 2 * MIN, troubles: [] }];
  try {
    // (the app names the zone of a time that differs from the phone's)
    for (const zone of ["Europe/Berlin", "Asia/Tokyo"]) {
      process.env.TZ = zone;
      const { trace } = await day(1, { plan, trace: true });
      shown.push((trace ?? []).filter((line) => line.includes(" sees ")));
    }
  } finally {
    if (TZ === undefined) delete process.env.TZ;
    else process.env.TZ = TZ;
  }
  expect(shown[0]?.length).toBeGreaterThan(5);
  expect(shown[1]).toEqual(shown[0]);
});

test("a service that starts while its feed is silent has nothing to show, which is no fault", async () => {
  const plan = anHour();
  const from = plan.start + 10 * MIN;
  const items: Item[] = [
    { kind: "ill", host: "ndw", how: "silent", from, to: from + 30 * MIN },
    { kind: "restart", at: from + 5 * MIN, how: "kill", downS: 10 },
  ];
  const { violations } = await day(1, { plan: { ...plan, items } });
  expect(violations).toEqual([]);
});

test("a planted fault is found", async () => {
  const patch = FAULTS["a closure blocks outside its hours"]?.();
  const { violations } = await day(1, { plan: anHour(), ...(patch && { patch }) });
  expect(violations.map((v) => v.rule)).toContain("open-road-is-open");
});
