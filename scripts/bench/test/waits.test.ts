import { describe, expect, it } from "vitest";
import { SOURCES_PARAM } from "../../../apps/web/src/charging/sources.ts";
import { type Answer, address, importing, isLive, merge, table, target } from "../waits.ts";
import { questions, travelDay } from "../waits-questions.ts";

const set = questions(false, "2026-12-29T07:00:00Z");
const of = (service: string) => {
  const q = set.find((x) => x.service === service);
  if (!q) throw new Error(service);
  return q;
};

describe("waits", () => {
  it("asks a gateway with its paths and a service without the gateway's prefix", () => {
    const live = target("live=https://openwebmap.org/");
    expect(address(live, of("search"))).toMatch(/^https:\/\/openwebmap\.org\/api\/search\/api\?q=/);
    const own = target("new=search=http://localhost:1,transit=http://localhost:2");
    expect(address(own, of("search"))).toMatch(/^http:\/\/localhost:1\/api\?q=/);
    expect(address(own, of("transit"))).toMatch(/^http:\/\/localhost:2\/api\/v6\//);
    expect(address(own, of("route"))).toBeUndefined();
    expect(() => target("new=serach=http://localhost:1")).toThrow("serach");
  });

  it("asks for the chargers and fuel currencies the app shows, under new comparison ids", () => {
    const charging = set.find((q) => q.kind === "charging");
    const fuel = set.find((q) => q.kind === "fuel prices");
    expect(charging?.path).toContain(`&sources=${SOURCES_PARAM}`);
    expect(fuel?.path).toContain("&credits=1&currencies=1");
    expect(charging?.id).toMatch(/\(v2\)$/);
    expect(fuel?.id).toMatch(/\(v2\)$/);
  });

  it("has questions with names of their own, and fewer for a small setup", () => {
    expect(new Set(set.map((q) => q.id)).size).toBe(set.length);
    const seven = questions(true, "2026-12-29T07:00:00Z");
    expect(seven.length).toBeLessThan(set.length);
    expect(new Set(seven.map((q) => q.kind))).toEqual(new Set(set.map((q) => q.kind)));
  });

  it("travels on an ordinary weekday", () => {
    expect(travelDay(new Date("2026-12-25T09:00:00Z"))).toBe("2026-12-29T07:00:00Z");
    expect(travelDay(new Date("2026-12-27T09:00:00Z"))).toBe("2026-12-29T07:00:00Z");
  });

  it("compares the middle of the later rounds, question by question", () => {
    const answers: Answer[] = [
      { id: "a", kind: "k", ms: { old: [900, 100, 102], new: [900, 130, 132] }, failed: {} },
      {
        id: "b",
        kind: "k",
        ms: { old: [900, 200, 202], new: [900, 230, 232] },
        failed: { new: 1 },
      },
    ];
    expect(table(answers).split("\n").at(-1)).toBe(
      "| k | 2 | 151 / 201 (900) | 181 / 231 (900) | +30 | 2.0 | 0 / 1 |",
    );
    // the fastest rounds instead: 100 and 200, 130 and 230
    expect(table(answers, true)).toContain("| 150 / 200 (900) | 180 / 230 (900) | +30 |");
  });

  it("counts a failure without timing it, and keeps the first round apart", () => {
    const answers: Answer[] = [
      {
        id: "a",
        kind: "k",
        ms: { old: [null, 500, 2], new: [900, null, 500] },
        failed: { new: 1 },
      },
      { id: "b", kind: "none", ms: { old: [null], new: [5] }, failed: { old: 1 } },
    ];
    expect(table(answers).split("\n").slice(2)).toEqual([
      "| k | 1 | 251 / 251 (–) | 500 / 500 (900) | +249 | – | 0 / 1 |",
      "| none | 0 | – | – | – | – | 1 / 0 |",
    ]);
    expect(table(answers, true)).toContain("| 500 / 500 (900) | +498 |");
  });

  it("says how many failures were refusals", () => {
    const a: Answer = {
      id: "a",
      kind: "k",
      ms: { live: [5, null, null] },
      failed: { live: 2 },
      refused: { live: 1 },
    };
    expect(table([a])).toContain("| 2 (1 refused) |");
    const both = merge([
      { label: "before", answers: [{ ...a, failed: {}, refused: {} }] },
      { label: "after", answers: [a] },
    ]);
    expect(table(both)).toContain("| 0 / 2 (1 refused) |");
  });

  it("is careful with every machine but this one", () => {
    expect(isLive(target("a=http://localhost:8080"))).toBe(false);
    expect(isLive(target("a=search=http://127.0.0.1:1"))).toBe(false);
    expect(isLive(target("a=https://openwebmap.org"))).toBe(true);
    expect(isLive(target("a=http://192.0.2.1"))).toBe(true);
  });

  it("puts two files next to each other and leaves out what only one has", () => {
    const a = (id: string, ms: number): Answer => ({
      id,
      kind: "k",
      ms: { live: [ms] },
      failed: {},
    });
    const both = merge([
      { label: "before", answers: [a("x", 1), a("y", 2)] },
      { label: "after", answers: [a("x", 3)] },
    ]);
    expect(both.map((x) => [x.id, x.ms])).toEqual([["x", { before: [1], after: [3] }]]);
  });

  it("leaves openwebmap.org alone while the timetables arrive", () => {
    expect(importing(new Date("2026-12-25T05:00:00Z"))).toBe(true);
    expect(importing(new Date("2026-12-25T08:00:00Z"))).toBe(false);
  });
});
