import { describe, expect, it } from "vitest";
import { compare, compareAll, median, signTest, table } from "./bench-verdict.ts";

const limit = { rel: 0.1, abs: 50 };

describe("signTest", () => {
  it("is the one-sided binomial tail", () => {
    expect(signTest(0, 10)).toBe(1);
    expect(signTest(10, 10)).toBeCloseTo(1 / 1024);
    expect(signTest(9, 10)).toBeCloseTo(11 / 1024);
    expect(signTest(8, 10)).toBeCloseTo(56 / 1024);
  });
});

describe("median", () => {
  it("takes the middle of even and odd lists", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNaN();
  });
});

describe("compare", () => {
  const a = [1000, 1100, 900, 1050, 980, 1020, 1010, 990, 1005, 995];

  it("calls a clear, consistent slowdown slower", () => {
    const b = a.map((x) => x * 1.25);
    const r = compare("load-cold", "mapDrawn", a, b, limit);
    expect(r.verdict).toBe("slower");
    expect(r.slowerRounds).toBe(10);
    expect(r.rel).toBeCloseTo(0.25, 1);
  });

  it("calls a clear speed-up faster", () => {
    const b = a.map((x) => x * 0.7);
    expect(compare("load-cold", "mapDrawn", a, b, limit).verdict).toBe("faster");
  });

  it("needs the change above the relative limit", () => {
    const b = a.map((x) => x * 1.08);
    expect(compare("load-cold", "mapDrawn", a, b, limit).verdict).toBe("same");
  });

  it("needs the change above the limit in ms", () => {
    const short = [100, 110, 90, 105, 98, 102, 101, 99, 100, 100];
    const b = short.map((x) => x * 1.4);
    expect(compare("search", "cardMs", short, b, limit).verdict).toBe("same");
  });

  it("is not decided by a few rounds", () => {
    // much slower in 6 of 10 rounds, faster in 4: no sign test passes
    const b = a.map((x, i) => (i < 6 ? x * 1.5 : x * 0.95));
    const r = compare("load-cold", "mapDrawn", a, b, limit);
    expect(r.slowerRounds).toBe(6);
    expect(r.verdict).toBe("same");
  });

  it("pairs by round and leaves out rounds without a time", () => {
    const b = a.map((x) => x * 1.3);
    b[2] = -1;
    const r = compare("load-cold", "mapDrawn", a, b, limit);
    expect(r.n).toBe(9);
    expect(r.verdict).toBe("slower");
  });

  it("gives no verdict on too few rounds", () => {
    const r = compare("load-cold", "mapDrawn", [1000, 1000, 1000], [2000, 2000, 2000], limit);
    expect(r.verdict).toBe("too few");
  });

  it("never fails a metric without a limit", () => {
    const r = compare(
      "pan",
      "frameP95",
      a,
      a.map((x) => x * 2),
      undefined,
    );
    expect(r.gated).toBe(false);
    expect(r.verdict).toBe("same");
  });
});

describe("compareAll", () => {
  it("compares the time metrics of the scenarios both URLs ran", () => {
    const rows = compareAll({
      targets: ["https://a", "https://b"],
      runs: 2,
      results: {
        "https://a": {
          jump: [
            { toSharpMs: 1000, tiles: 30 },
            { toSharpMs: 900, tiles: 30 },
          ],
          pan: [{ settleMs: 100 }],
        },
        "https://b": {
          jump: [
            { toSharpMs: 1100, tiles: 30 },
            { toSharpMs: 1000, tiles: 31 },
          ],
        },
      },
    });
    expect(rows.map((r) => `${r.scenario} ${r.metric}`)).toEqual(["jump toSharpMs"]);
    expect(rows[0]?.delta).toBe(100);
    expect(table(rows)).toContain("| jump | toSharpMs");
  });
});
