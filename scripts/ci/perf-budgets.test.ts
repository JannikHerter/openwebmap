import { describe, expect, it } from "vitest";
import {
  BUDGETS_FILE,
  type Budgets,
  change,
  evaluate,
  failures,
  markdownTable,
  textTable,
  withoutWebBuild,
} from "./perf-budgets.ts";

const budgets: Budgets = {
  tolerance: 0.02,
  metrics: {
    "web.initial.js": { budget: 100_000, unit: "bytes", what: "first load" },
    "web.initial.files": { budget: 12, unit: "count", tolerance: 0, what: "files" },
    "android.apk.debug": { budget: 80_000_000, unit: "bytes", what: "APK" },
  },
};

describe("performance budgets", () => {
  it("passes up to the budget plus the tolerance, and fails above", () => {
    const status = (js: number, files = 12) =>
      evaluate(budgets, { "web.initial.js": js, "web.initial.files": files }).map((r) => r.status);
    expect(status(102_000)).toEqual(["ok", "ok", "not measured"]);
    expect(status(102_001)).toEqual(["over", "ok", "not measured"]);
    expect(status(90_000, 13)).toEqual(["ok", "over", "not measured"]);
  });

  it("says what is over, by how much, and where to raise the budget", () => {
    const rows = evaluate(
      budgets,
      { "web.initial.js": 130_000, "web.initial.files": 12, "android.apk.debug": 1 },
      { "web.initial.js": 99_000, "web.initial.files": 10 },
    );
    expect(failures(rows, true)).toEqual([
      "web.initial.js is 130.0 kB, over its budget of 100.0 kB (the most with the tolerance: " +
        "102.0 kB; main: 99.0 kB). Make it smaller, or raise the budget in " +
        `${BUDGETS_FILE} and give the reason in the PR.`,
    ]);
    expect(change(rows[0] as (typeof rows)[0])).toBe("+31.0 kB (+31.3 %)");
    const tiny = evaluate(budgets, { "web.initial.js": 999_600 }, { "web.initial.js": 1e6 });
    expect(change(tiny[0] as (typeof tiny)[0])).toBe("−0.4 kB");
    expect(textTable(rows)).toContain("OVER BUDGET");
    expect(markdownTable(rows)).toContain("| ❌ | `web.initial.js` | 130.0 kB | 100.0 kB |");
    expect(markdownTable(rows)).toContain("| ✅ | `web.initial.files` | 12 | 12 | +2 (+20.0 %) |");
  });

  it("fails a metric without a budget, and a missing one only when all are required", () => {
    const rows = evaluate(budgets, {
      "web.initial.js": 1,
      "web.initial.files": 1,
      "web.new": 5,
    });
    expect(failures(rows, false)).toEqual([`web.new (5) has no budget in ${BUDGETS_FILE}.`]);
    expect(failures(rows, true)).toContain("android.apk.debug wasn't measured.");
  });

  it("suggests lowering a budget the value is far below", () => {
    const rows = evaluate(budgets, { "web.initial.js": 50_000 });
    expect(textTable(rows)).toContain("ok, 50 % below: lower the budget?");
  });
});

it("skipping the bundle still enforces the map style and requires the APK", () => {
  const limits = withoutWebBuild({
    ...budgets,
    metrics: {
      ...budgets.metrics,
      "map.style.layers": { budget: 10, unit: "count", what: "layers" },
    },
  });
  const rows = evaluate(limits, { "map.style.layers": 11 });
  expect(rows.map((row) => [row.name, row.status])).toEqual([
    ["android.apk.debug", "not measured"],
    ["map.style.layers", "over"],
  ]);
  expect(failures(rows, true)).toHaveLength(2);
});
