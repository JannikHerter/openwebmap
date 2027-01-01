import { expect, test } from "vitest";
import { findCauses } from "../src/causes.ts";
import { type Check, hash, judgeTime, type Truth } from "../src/check.ts";
import { compare, mayReplace, score, worstLosses } from "../src/score.ts";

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

/** The same questions to a second engine. */
const against = (checks: Check[], answer: (c: Check, i: number) => number | null): Check[] =>
  checks.map((c, i) => {
    const s = answer(c, i);
    return {
      ...c,
      answers: { ...c.answers, new: s },
      error: s === null ? c.error : { ...c.error, new: s / c.truth.value - 1 },
      verdict: { ...c.verdict, new: judgeTime(s, c.truth) },
    };
  });
const byRoad = (c: Check) => String(c.features.road);

test("a road that only looks wrong once a larger cause is taken out is no cause", () => {
  const causes = findCauses(
    world((f) => (f.limit === 80 && f.road !== "motorway" ? 0.4 : 0)),
    "today",
  );
  expect(causes.every((c) => c.bias > 0.2)).toBe(true);
  // each wrong answer is counted once
  expect(causes.reduce((n, c) => n + c.newlyOff, 0)).toBeLessThanOrEqual(
    world((f) => (f.limit === 80 && f.road !== "motorway" ? 0.4 : 0)).filter(
      (c) => c.verdict.today === "off",
    ).length,
  );
});

test("a new engine that wins on average but loses on one kind of road is caught", () => {
  const both = against(
    world(() => 0.2, "old"),
    (c, i) => 200 * (c.features.road === "secondary" ? 1.5 : 1 + ((i % 10) - 5) / 100),
  );
  expect(score(both, "new").typical).toBeLessThan(score(both, "old").typical);
  const result = compare(both, "old", "new", byRoad);
  expect(Object.fromEntries(result.map((r) => [r.group, r.result]))).toEqual({
    motorway: "better",
    primary: "better",
    secondary: "worse",
  });
  expect(mayReplace(result)).toBe("no");
  expect(worstLosses(both, "old", "new", 3).every((c) => c.features.road === "secondary")).toBe(
    true,
  );
});

test("one repaired outlier doesn't pay for 59 new mistakes", () => {
  const old = world(() => 0, "old").slice(0, 60);
  const outlier = { ...old[0], answers: { old: 2400 }, error: { old: 11 } } as Check;
  const both = against([outlier, ...old.slice(1)], (_, i) => (i ? 250 : 200));
  expect(compare(both, "old", "new", () => "all")[0]?.result).toBe("worse");
});

test("no answer is a loss", () => {
  const both = against(
    world(() => 0, "old"),
    (_, i) => (i % 5 ? 200 : null),
  );
  expect(score(both, "new").none).toBe(120);
  expect(mayReplace(compare(both, "old", "new", byRoad))).toBe("no");
});

test("too few checks and too much noise decide nothing", () => {
  const same = against(
    world(() => 0, "old"),
    () => 200,
  );
  expect(mayReplace(compare(same, "old", "new", byRoad))).toBe("yes");
  expect(mayReplace(compare(same.slice(0, 59), "old", "new", byRoad))).toBe("not decided");
  expect(mayReplace([])).toBe("not decided");
  // both are wrong half of the time, each at other places: 80 of them don't tell who is better
  const noisy = against(
    world((f) => (f.lights === "some" ? 0.4 : 0), "old").slice(0, 80),
    (_, i) => (i % 2 ? 280 : 200),
  );
  expect(mayReplace(compare(noisy, "old", "new", () => "all"))).toBe("not decided");
});

test("groups that are too small are judged together", () => {
  const both = against(
    world(() => 0, "old"),
    () => 200,
  ).slice(0, 200);
  const groups = compare(
    both,
    "old",
    "new",
    (c) => `${byRoad(c)} ${c.features.limit} ${c.features.lights}`,
    byRoad,
    () => "NL",
  );
  expect(groups.every((g) => g.checks >= 60)).toBe(true);
  expect(groups.some((g) => /others|all/.test(g.group))).toBe(true);
});

test("gains on many large roads don't pay for a few small ones that got worse", () => {
  const old = world(() => 0, "old");
  const both = against(
    // one in ten large roads was wrong and is repaired, all 40 small ones become wrong
    old.map((c, i) => ({
      ...c,
      features: { road: i < 40 ? "trunk" : "motorway" },
      verdict: { old: i >= 40 && i % 10 === 0 ? ("off" as const) : ("ok" as const) },
      answers: { old: i >= 40 && i % 10 === 0 ? 400 : 200 },
    })),
    (_, i) => (i < 40 ? 320 : 200),
  );
  const result = compare(both, "old", "new", byRoad, () => "NL");
  expect(result.find((r) => r.group === "trunk")?.result).toBe("worse");
  expect(mayReplace(result)).toBe("no");
});

test("a small group that got slower without a wrong answer still says no", () => {
  const old = world(() => 0, "old").map((c, i) => ({
    ...c,
    features: { road: i < 50 ? "trunk" : "motorway" },
  }));
  const both = against(old, (c, i) => (i < 50 ? 236 : (c.answers.old as number)));
  expect(score(both, "new").off).toBe(0);
  expect(worstLosses(both, "old", "new", 100)).toHaveLength(50);
  expect(mayReplace(compare(both, "old", "new", byRoad, () => "NL"))).toBe("no");
});

test("a tiny change that is certain is no loss", () => {
  const both = against(
    world(() => 0.1, "old"),
    (c) => (c.answers.old as number) * 1.01,
  );
  expect(mayReplace(compare(both, "old", "new", byRoad))).toBe("yes");
});

test("a change inside what the measurement can't tell is neither better nor worse", () => {
  // car data is up to 30 % too fast in town: 5 % and 25 % above it are both right
  const old = world(() => 0.25, "old").map((c) => ({ ...c, truth: { ...c.truth, high: 270 } }));
  const both = against(old, () => 210);
  expect(compare(both, "old", "new", () => "all")[0]?.result).toBe("same");
});
