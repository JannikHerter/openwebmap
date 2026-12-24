import { expect, test } from "vitest";
import { findCauses } from "../src/causes.ts";
import { type Check, hash, judgeTime, type Truth } from "../src/check.ts";
import { compare, score, worstLosses } from "../src/score.ts";

const truth = (value: number): Truth => ({
  value,
  source: "test",
  method: "by-definition",
  heldOut: true,
});

/** 600 made-up drives with a small error of their own (±5 %), and a planted one on some roads. */
function world(planted: (f: Check["features"]) => number, engine = "today"): Check[] {
  return Array.from({ length: 600 }, (_, i) => {
    const pick = (salt: string, of: Array<string | number>) =>
      of[hash(`${salt}${i}`) % of.length] as string | number;
    const features = {
      road: pick("road", ["motorway", "primary", "secondary"]),
      limit: pick("limit", [50, 80, 100]),
      lights: pick("lights", ["none", "some"]),
      by: pick("by", ["loop", "camera"]),
      hour: 9,
    };
    const own = ((hash(`noise${i}`) % 1000) / 1000 - 0.5) / 10;
    const error = (1 + own) * (1 + planted(features)) - 1;
    const answer = 200 * (1 + error);
    return {
      id: String(i),
      kind: "drive-time",
      at: "2026-12-24T09:19:00Z",
      place: { country: "NL", lon: 5, lat: 52 },
      question: {},
      answers: { [engine]: answer },
      truth: truth(200),
      verdict: { [engine]: judgeTime(answer, truth(200)) },
      error: { [engine]: error },
      features,
    };
  });
}

test("hundreds of wrong answers become the one cause behind them", () => {
  const causes = findCauses(
    world((f) => (f.road === "primary" && f.limit === 80 ? 0.4 : 0)),
    "today",
  );
  expect(causes).toHaveLength(1);
  expect(causes[0]?.where).toEqual({ limit: 80, road: "primary" });
  expect(causes[0]?.bias).toBeCloseTo(0.4, 1);
  expect(causes[0]?.off).toBe(causes[0]?.checks);
});

test("two causes are found, the larger one first", () => {
  const causes = findCauses(
    world((f) => (f.road === "motorway" ? 0.35 : f.lights === "some" ? -0.25 : 0)),
    "today",
  );
  expect(causes[0]?.where).toEqual({ road: "motorway" });
  expect(causes.slice(1).every((c) => c.where.lights === "some" && c.bias < -0.2)).toBe(true);
});

test("no cause is made up from noise, and how it was measured is none", () => {
  expect(
    findCauses(
      world(() => 0),
      "today",
    ),
  ).toEqual([]);
  expect(
    findCauses(
      world((f) => (f.by === "loop" ? 0.3 : 0)),
      "today",
    ).map((c) => c.where),
  ).not.toContainEqual({ by: "loop" });
});

test("an answer is only wrong outside the range the measurement can be wrong by", () => {
  const cars: Truth = { ...truth(100), low: 95, high: 130 };
  expect(judgeTime(110, cars)).toBe("ok");
  expect(judgeTime(145, cars)).toBe("unclear");
  expect(judgeTime(170, cars)).toBe("off");
  expect(judgeTime(60, cars)).toBe("off");
  expect(judgeTime(null, cars)).toBe("off");
  // a few seconds on a short stretch are no mistake
  expect(judgeTime(30, truth(20))).toBe("ok");
});

test("a new engine that wins on average but loses on one kind of road is caught", () => {
  const old = world(() => 0.2, "old");
  const both = old.map((c, i) => {
    const error = c.features.road === "secondary" ? 0.5 : ((i % 10) - 5) / 100;
    return {
      ...c,
      error: { ...c.error, new: error },
      verdict: { ...c.verdict, new: error > 0.3 ? ("off" as const) : ("ok" as const) },
    };
  });
  expect(score(both, "new").typical).toBeLessThan(score(both, "old").typical);
  const result = compare(both, "old", "new", (c) => String(c.features.road));
  expect(Object.fromEntries(result.map((r) => [r.group, r.result]))).toEqual({
    motorway: "better",
    primary: "better",
    secondary: "worse",
  });
  expect(worstLosses(both, "old", "new", 3).every((c) => c.features.road === "secondary")).toBe(
    true,
  );
});
