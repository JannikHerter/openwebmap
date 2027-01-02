import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  barcelonaSegments,
  createBarcelonaFlowSource,
  FreeSections,
  followingMatcher,
  follows,
  orientSections,
  parseSections,
  parseStates,
} from "../src/sources/barcelona-flow.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const read = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const SECTIONS = read("barcelona-sections.csv");
const STATES = read("barcelona-states.dat");
const NOW = "2026-12-23T21:52:00Z"; // the states are from 22:50:53 local time
const HOUR = 3600_000;

const sections = orientSections(parseSections(SECTIONS));
const east = (id: string) => {
  const line = sections.find((s) => s.id === id)?.line;
  return line && (line.at(-1)?.[0] ?? 0) > (line[0]?.[0] ?? 0);
};

afterEach(() => vi.unstubAllGlobals());

describe("Barcelona's sections", () => {
  it("turns the lines the way the names say", () => {
    const drawn = new Map(parseSections(SECTIONS).map((s) => [s.id, s.line]));
    // Diagonal from Maria Cristina (west) to Numància (east), drawn westwards, and the way back
    expect(east("7")).toBe(true);
    expect(sections.find((s) => s.id === "7")?.line).toEqual(drawn.get("7")?.toReversed());
    expect(east("8")).toBe(false);
    // Numància is drawn as it is driven
    expect(sections.find((s) => s.id === "108")?.line).toEqual(drawn.get("108"));
  });

  it("leaves out sections whose direction isn't clear", () => {
    // 401 and 402 have the same name, for the two carriageways of a street
    expect(parseSections(SECTIONS).filter((s) => ["401", "402"].includes(s.id))).toHaveLength(2);
    expect(sections.filter((s) => ["401", "402"].includes(s.id))).toEqual([]);
    // no other section of the sample tells where these end
    expect(sections.filter((s) => ["36", "516"].includes(s.id))).toEqual([]);
  });
});

describe("Barcelona's states", () => {
  it("reads the local time, and nothing old", () => {
    const states = parseStates(STATES, Date.parse(NOW));
    expect(states).toHaveLength(15);
    expect(states[0]).toEqual({ id: "7", state: "1", at: Date.parse("2026-12-23T21:50:00Z") });
    expect(parseStates(STATES, Date.parse(NOW) + HOUR)).toEqual([]);
  });

  it("maps the states, without no data and closed", () => {
    const [section] = sections;
    if (!section) throw new Error("no section");
    const at = Date.parse(NOW);
    const all = new Map([..."0123456"].map((s) => [s, { ...section, id: s, historyKey: s }]));
    const states = [..."0123456"].map((s) => ({ id: s, state: s, at }));
    expect(barcelonaSegments(all, states, new FreeSections()).map((s) => s.id)).toEqual([
      "barcelona-flow:1",
      "barcelona-flow:2",
    ]);
    const free = new FreeSections();
    for (const { id } of states) free.believes(id, "1", at - HOUR);
    const segments = barcelonaSegments(all, states, free);
    expect(segments.map((s) => [s.id.split(":")[1], s.state])).toEqual([
      ["1", "fliessend"],
      ["2", "fliessend"],
      ["3", "dicht"],
      ["4", "zäh"],
      ["5", "stockend"],
    ]);
  });

  it("believes a jam only where the street was free within a day", () => {
    const free = new FreeSections();
    // broken: always jammed, or jammed whenever there is data
    expect(free.believes("516", "4", 0)).toBe(false);
    expect(free.believes("230", "0", 0)).toBe(false);
    expect(free.believes("230", "5", HOUR)).toBe(false);
    expect(free.believes("7", "2", 0)).toBe(true);
    expect(free.believes("7", "5", 10 * HOUR)).toBe(true);
    expect(free.believes("7", "5", 25 * HOUR)).toBe(false);
    expect(free.believes("7", "1", 26 * HOUR)).toBe(true);
    expect(free.believes("7", "3", 27 * HOUR)).toBe(true);
  });
});

describe("matches", () => {
  const line: Position[] = [
    [2.15, 41.39],
    [2.156, 41.39],
  ];
  /** The line, `m` metres further north. */
  const beside = (m: number) => line.map(([x, y]): Position => [x, y + m / 110_540]);
  const [a, b] = line as [Position, Position];

  it("follow the section's line, not the way round the block", () => {
    expect(follows(line, beside(20))).toBe(true);
    expect(follows(line, beside(40))).toBe(false);
    // there, but by the parallel street 110 m away
    expect(follows(line, [a, [2.15, 41.391], [2.156, 41.391], b])).toBe(false);
    // the match covers a part only, or goes on for as long again
    expect(follows(line, [a, [2.153, 41.39]])).toBe(false);
    expect(follows(line, [a, [2.162, 41.39]])).toBe(false);
  });

  it("are refused when they don't, from the cache too", async () => {
    const answer = (shape: Position[]) => ({ edges: [], shape, lengthM: 500 });
    const req = { coords: line };
    const matcher = (match: ReturnType<typeof answer> | null) =>
      followingMatcher({ cached: () => match, match: async () => match ?? undefined });
    expect(matcher(answer(beside(10))).cached(req)).toBeTruthy();
    expect(matcher(answer(beside(90))).cached(req)).toBeUndefined();
    expect(matcher(null).cached(req)).toBeNull(); // not asked yet
    expect(await matcher(answer(beside(10))).match(req)).toBeTruthy();
    expect(await matcher(answer(beside(90))).match(req)).toBeUndefined();
  });
});

describe("the source", () => {
  function withHistory() {
    const clock = pollContext(NOW);
    const dir = mkdtempSync(join(tmpdir(), "owm-barcelona-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    clock.ctx.stateDir = dir;
    return { ...clock, file: join(dir, "barcelona-free.json") };
  }

  it("keeps the same morning queues across a restart, until the evening reading expires", async () => {
    const { ctx, advance, file } = withHistory();
    let states = STATES;
    stubFetch((url) => new Response(url.endsWith(".csv") ? SECTIONS : states));
    const continuous = createBarcelonaFlowSource();
    await continuous.poll(ctx);
    const replay = { ...ctx, stateDir: undefined };
    advance(10 * HOUR);
    states = "7#20261224085000#4#4";
    const morning = await continuous.poll(replay);
    expect(morning.itemCount).toBe(1);
    expect(await createBarcelonaFlowSource().poll(ctx)).toEqual(morning);
    // The file is two minutes behind. A restart while it still says exactly 24 h must agree.
    advance(14 * HOUR);
    states = "7#20261224225000#4#4";
    const boundary = await createBarcelonaFlowSource().poll(ctx);
    expect(boundary.itemCount).toBe(1);
    expect(await createBarcelonaFlowSource().poll(ctx)).toEqual(boundary);
    advance(HOUR);
    states = "7#20261224235000#4#4";
    expect((await createBarcelonaFlowSource().poll(ctx)).itemCount).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
  });

  it("forgets a changed section but keeps its unchanged neighbour", async () => {
    const { ctx, advance, file } = withHistory();
    let csv = SECTIONS;
    let states = STATES;
    stubFetch((url) => new Response(url.endsWith(".csv") ? csv : states));
    await createBarcelonaFlowSource().poll(ctx);
    advance(10 * HOUR);
    csv = SECTIONS.replace("2.132701524574889", "2.133");
    expect(orientSections(parseSections(csv)).some((s) => s.id === "7")).toBe(true);
    states = "7#20261224085000#4#4\n8#20261224085000#4#4";
    expect((await createBarcelonaFlowSource().poll(ctx)).itemCount).toBe(1);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))).toEqual([
      sections.find((s) => s.id === "8")?.historyKey,
    ]);
  });

  it("can still learn from the feed when the saved file is unreadable", async () => {
    const { ctx, file, logs } = withHistory();
    writeFileSync(file, "{");
    stubFetch((url) => new Response(url.endsWith(".csv") ? SECTIONS : STATES));
    expect((await createBarcelonaFlowSource().poll(ctx)).itemCount).toBe(2);
    expect(logs[0]).toContain("cannot read free states");
  });

  it("loads the sections once a day, and keeps them when that fails", async () => {
    const { ctx, advance, logs, now } = pollContext(NOW);
    let csv = SECTIONS;
    const states = () => {
      const local = new Date(now() + HOUR).toISOString().replace(/\D/g, "").slice(0, 14);
      return STATES.replaceAll("20261223225053", local);
    };
    const asked = stubFetch((url) => new Response(url.endsWith(".csv") ? csv : states()));
    const source = createBarcelonaFlowSource();
    // 7 and 8: the only ones of the sample with both a direction and a state
    expect((await source.poll(ctx)).itemCount).toBe(2);
    advance(5 * 60_000);
    asked.length = 0;
    await source.poll(ctx);
    expect(asked).toHaveLength(1);
    advance(24 * HOUR);
    csv = "";
    expect((await source.poll(ctx)).itemCount).toBe(2);
    expect(logs).toEqual(["barcelona-flow: keeping the old sections: no sections in the file"]);
    // … and asks again an hour later, not with every poll
    asked.length = 0;
    advance(5 * 60_000);
    await source.poll(ctx);
    expect(asked).toHaveLength(1);
    advance(HOUR);
    await source.poll(ctx);
    expect(asked).toHaveLength(3);
  });

  it("slows a jammed street once it was free, and only where the match follows it", async () => {
    const { ctx, advance, now } = pollContext(NOW);
    let [state, off, edgeM] = [4, 0, 500];
    const edge = { id: 1, wayId: 1, speedKph: 40, speedLimitKph: 50, roadClass: "secondary" };
    Object.assign(ctx.matcher, {
      cached: () => null,
      match: async ({ coords }: { coords: Position[] }) => ({
        shape: coords.map(([x, y]) => [x, y + off]),
        edges: [{ ...edge, lengthM: 500, beginShapeIndex: 0, endShapeIndex: coords.length - 1 }],
        lengthM: 500,
      }),
      locate: async () => [{ id: 1, lengthM: edgeM }],
    });
    stubFetch((url) => {
      const local = new Date(now() + HOUR).toISOString().replace(/\D/g, "").slice(0, 14);
      return new Response(url.endsWith(".csv") ? SECTIONS : `7#${local}#${state}#0`);
    });
    const source = createBarcelonaFlowSource();
    const poll = async () => {
      advance(5 * 60_000);
      const { edgeSpeeds, flow } = await source.poll(ctx);
      return [flow.length, Math.round(edgeSpeeds.get(1)?.speedKph ?? 0)];
    };
    expect(await poll()).toEqual([0, 0]); // jammed since the start: broken, for all we know
    state = 1;
    expect(await poll()).toEqual([1, 0]);
    state = 4;
    expect(await poll()).toEqual([1, 15]);
    edgeM = 5000; // the section is a tenth of the edge
    expect((await poll())[1]).toBe(0);
    [edgeM, off] = [500, 0.001];
    expect(await poll()).toEqual([0, 0]); // a street 110 m away
  });

  it("fails when the file is no longer written", async () => {
    const { ctx, advance } = pollContext(NOW);
    stubFetch((url) => new Response(url.endsWith(".csv") ? SECTIONS : STATES));
    advance(HOUR);
    await expect(createBarcelonaFlowSource().poll(ctx)).rejects.toThrow("no current states");
  });
});
