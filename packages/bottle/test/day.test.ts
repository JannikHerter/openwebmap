import { beforeAll, expect, test } from "vitest";
import { FAULTS } from "../src/faults.ts";
import type { Closure, Plan } from "../src/world/plan.ts";
import { type DayResult, day, planOf } from "../src/world/world.ts";

const MIN = 60_000;

/** Seed 1's country for an hour, with one closure that is in force from the 30th minute. */
function anHour(): Plan {
  const plan = planOf(1);
  const start = plan.start + 9 * 60 * MIN;
  const closure = plan.items.find(
    (i): i is Closure => i.kind === "closure" && i.publisher === "autobahn" && i.means === "closed",
  ) as Closure;
  const window: [number, number] = [start + 30 * MIN, start + 600 * MIN];
  return {
    ...plan,
    start,
    hours: 1,
    items: [
      {
        ...closure,
        form: "span",
        windows: [window],
        shown: [start - 600 * MIN, window[1]],
        twin: false,
      },
    ],
  };
}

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

test("a planted fault is found", async () => {
  const patch = FAULTS["a closure blocks outside its hours"]?.();
  const { violations } = await day(1, { plan: anHour(), ...(patch && { patch }) });
  expect(violations.map((v) => v.rule)).toContain("open-road-is-open");
});
