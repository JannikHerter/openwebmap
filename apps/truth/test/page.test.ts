import { expect, it } from "vitest";
import { page } from "../src/page.ts";

it("shows a kind without times, and a source's name as text", () => {
  const html = page({
    from: "2026-12-23T04:00:00Z",
    to: "2026-12-23T22:00:00Z",
    scores: [
      {
        country: "CH",
        kind: "departure",
        source: "<b>record</b>",
        engine: "today",
        checks: 2000,
        ok: 1941,
        off: 0,
        unclear: 59,
        none: 3,
        timedOut: 3,
        bias: Number.NaN,
        typical: Number.NaN,
        p90: Number.NaN,
      },
    ],
    causes: { today: [] },
    comparison: [],
  });
  expect(html).toContain("1,941");
  expect(html).toContain("3 times too slow");
  expect(html).not.toMatch(/NaN|<b>|undefined/);
});
