import { describe, expect, it } from "vitest";
import { report } from "./report.ts";
import type { Sample } from "./simulate.ts";
import { compare as compareOn, type Round, undecided } from "./verdict.ts";

const compare = (a: Round[], b: Round[]) => compareOn(a, b, { mobile: true });

const round = (drawn: number, main = 2000, requests = 50): Round => ({
  load: {
    times: { "map drawn": drawn },
    work: { main, workers: 6000, longest: 300, layouts: 15 },
    spent: { main: 0, workers: 0, network: 0, timers: 0 },
    requests: Array.from({ length: requests }, (_, i) => [`/${i}`, 1024]),
  } as Sample,
});
const verdict = (a: Round[], b: Round[], metric = "map drawn") =>
  compare(a, b).find((r) => r.metric === metric)?.verdict;

describe("a fresh comparison of identical builds", () => {
  const reload = (workers: number): Round => ({
    reload: {
      times: {},
      work: { workers },
      requests: [],
      spent: { main: 0, workers: 0, network: 0, timers: 0 },
    },
  });
  // The same build twice on a busy machine. Two cities exceed the limit, one doesn't.
  const a = [6484, 9121, 4923].map(reload);
  const b = [7055, 10006, 4888].map(reload);
  const result = (x: Round[], y: Round[], sameBuild: boolean) =>
    report(compare(x, y), [x, y], sameBuild);

  it("reports drift in either direction without calling it a change to the build", () => {
    const forward = result(a, b, true);
    const reverse = result(b, a, true);
    for (const { text, exitCode } of [forward, reverse]) {
      expect(exitCode).toBe(2);
      expect(text).toContain("A/A check failed");
      expect(text).not.toMatch(/slower|faster/i);
    }
    expect(forward.text).toContain("reload workers +571");
    expect(reverse.text).toContain("reload workers -571");
    expect(result(a, a, true).exitCode).toBe(0);
  });

  it("still counts the same difference between two builds", () => {
    expect(result(a, b, false).exitCode).toBe(1);
    expect(result(b, a, false).exitCode).toBe(0);
  });
});

describe("compare", () => {
  it("has a limit per metric and device", () => {
    const reload = (drawn: number) =>
      ({ load: round(3000).load, reload: round(drawn).load }) as Round;
    const of = (drawn: number, mobile: boolean) =>
      compareOn([reload(1000), reload(1000)], [reload(drawn), reload(drawn)], { mobile }).find(
        (r) => r.scenario === "reload",
      )?.verdict;
    expect(of(1050, true)).toBe("slower");
    expect(of(1050, false)).toBe("unclear");
    expect(of(1070, false)).toBe("slower");
  });

  it("is done after one round when nothing changed", () => {
    const rows = compare([round(3000)], [round(3020)]);
    expect(rows.every((r) => r.verdict === "same")).toBe(true);
    expect(undecided(rows, 1).size).toBe(0);
  });

  it("wants a change confirmed by a second round", () => {
    expect(verdict([round(3000)], [round(3500)])).toBe("unclear");
    expect([...undecided(compare([round(3000)], [round(3500)]), 1)]).toEqual(["load"]);
    expect(verdict([round(3000), round(2800)], [round(3500), round(3300)])).toBe("slower");
    expect(verdict([round(3500), round(3300)], [round(3000), round(2800)])).toBe("faster");
  });

  it("doesn't take one odd round for a change", () => {
    const a = [round(3000), round(2800), round(3100)];
    expect(verdict(a, [round(3500), round(2810), round(3090)])).toBe("same");
  });

  it("doesn't decide when rounds contradict each other", () => {
    const a = [round(3000), round(2800), round(3100)];
    expect(verdict(a, [round(3500), round(3300), round(2500)])).toBe("unclear");
    // but these only say that it is noise
    expect(verdict(a, [round(3500), round(2300), round(3110)])).toBe("same");
  });

  it("looks at a second city when the builds load different things", () => {
    const [a, b] = [round(3000), round(3000, 2000, 60)];
    expect([...undecided(compare([a], [b]), 1)]).toEqual(["load"]);
    expect(undecided(compare([a, a], [b, b]), 2).size).toBe(0);
  });

  it("judges the work apart from the time", () => {
    const rows = compare([round(3000), round(3000)], [round(3000, 2400), round(3000, 2400)]);
    expect(rows.filter((r) => r.verdict === "slower").map((r) => r.metric)).toEqual(["main"]);
  });

  it("tells more requests without calling the build slower", () => {
    const a = [round(3000), round(3000)];
    const rows = compare(a, [round(3000, 2000, 60), round(3000, 2000, 60)]);
    expect(rows.find((r) => r.metric === "requests")).toMatchObject({
      verdict: "slower",
      decides: false,
    });
    expect(rows.some((r) => r.decides && r.verdict !== "same")).toBe(false);
  });
});
