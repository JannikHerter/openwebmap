import type { TrafficEvent } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { type EventsLine, EventsRecorder } from "../src/events.ts";
import { type FlowLine, FlowRecorder, NONE, type ShapesLine, speedsOf } from "../src/flow.ts";
import { archive, fakeService, MIN, ndjson, T0 } from "./fakes.ts";

const FLOW = "/internal/archive/flow/s";
/** An item of the traffic service, on a road of its own if the test doesn't care. */
const item = ([id, kph, free, age, road = [["primary", `line of ${id}`]]]: unknown[]) => [
  id,
  kph,
  free,
  age,
  road,
];

async function flowSetup(a: Awaited<ReturnType<typeof archive>>) {
  const now = { at: T0, flow: [] as unknown[][] };
  const { service, asked } = fakeService({
    [FLOW]: () => ndjson({ at: now.at }, now.flow.map(item)),
  });
  const start = async () => {
    const r = new FlowRecorder(service, "s", a.writer("flow/s"), a.writer("shapes/s", "month"));
    await r.init(`${a.dir}/shapes/s`);
    return r;
  };
  return { now, asked, start };
}

describe("FlowRecorder", () => {
  it("gives back every speed, also of a sensor that comes later or drops out", async () => {
    const a = await archive();
    const { now, start } = await flowSetup(a);
    const recorder = await start();
    const rounds = [
      [
        ["a", 100, 120, 60],
        ["b", 0, 50, 80],
      ],
      [
        ["b", 30, 50, 80],
        ["c", 80, 0, null],
        ["a", 90, 120, 60],
      ],
      [["a", 90, 110, 60]],
      [
        ["b", 31, 50, 70],
        ["a", 91, 110, 60],
      ],
    ];
    for (const [i, flow] of rounds.entries()) {
      now.at = T0 + i * 5 * MIN;
      now.flow = flow;
      expect(await recorder.record(now.at)).toBe(true);
    }
    const [lines = []] = await a.read<FlowLine>("flow/s");
    const all: number[][] = [];
    let last: unknown;
    for await (const { t, ids, kph, free } of speedsOf(lines)) {
      all.push([...kph]);
      last = [t, Object.fromEntries(ids.map((id, i) => [id, [kph[i], free[i]]]))];
    }
    expect(last).toEqual([(T0 + 15 * MIN) / 1000, { a: [91, 110], b: [31, 50], c: [NONE, 0] }]);
    expect(all).toEqual([
      [100, 0],
      [90, 30, 80],
      [90, NONE, NONE],
      [91, 31, NONE],
    ]);
    expect(lines.map((l) => l.age)).toEqual([80, 80, 60, 70]);
    expect(lines[2]?.ids).toBeUndefined();
  });

  it("keeps raw NDW travel times but stops using a stretch after an impossible speed", async () => {
    const a = await archive();
    const { now, start } = await flowSetup(a);
    const recorder = await start();
    const raw = [180, 184, 760, NONE, 95];
    for (const [i, speed] of raw.entries()) {
      now.at = T0 + i * 5 * MIN;
      now.flow = [
        ["ndw-traveltime:queue", 0, 0, 60],
        ["ndw-speed:detector", 184, 0, 60],
      ];
      if (speed !== NONE) now.flow.push(["ndw-traveltime:stretch", speed, 0, 60]);
      await recorder.record(now.at);
    }
    const [lines = []] = await a.read<FlowLine>("flow/s");
    const observed = [];
    const usable = [];
    for await (const { kph, rawKph } of speedsOf(lines)) {
      observed.push(rawKph[2]);
      usable.push(kph[2]);
      expect(kph.slice(0, 2)).toEqual([0, 184]);
    }
    expect(observed).toEqual(raw);
    expect(usable).toEqual([180, NONE, NONE, NONE, NONE]);
  });

  it("doesn't mix up the roads after an answer that broke off", async () => {
    const a = await archive();
    const good = (at: number, ...items: unknown[][]) => ndjson({ at }, items.map(item));
    const answers = [
      good(T0, ["a", 50, 50, 0]),
      // a road that is new, and then nothing
      new Response(`{"at":${T0 + MIN}}\n[["new",60,50,0,[]]]\n`),
      good(T0 + 2 * MIN, ["b", 20, 50, 0], ["a", 40, 50, 0]),
    ];
    const { service, asked } = fakeService({ [FLOW]: () => answers.shift() });
    const recorder = new FlowRecorder(service, "s", a.writer("flow/s"), a.writer("shapes/s"));
    await recorder.record(T0);
    await expect(recorder.record(T0 + MIN)).rejects.toThrow("cut off");
    await recorder.record(T0 + 2 * MIN);
    expect(asked.at(-1)).toBe(`${FLOW}?since=${T0}`);
    const rounds: unknown[] = [];
    for (const lines of await a.read<FlowLine>("flow/s"))
      for await (const s of speedsOf(lines))
        rounds.push(Object.fromEntries(s.ids.map((id, i) => [id, s.kph[i]])));
    expect(rounds).toEqual([{ a: 50 }, { b: 20, a: 40 }]);
  });

  it("asks only for what is newer, and starts over in a new day's file", async () => {
    const a = await archive();
    const { now, asked, start } = await flowSetup(a);
    const recorder = await start();
    now.flow = [["a", 50, 50, 0]];
    await recorder.record(T0);
    now.at = T0 + 20 * 60 * MIN;
    await recorder.record(now.at);
    expect(asked).toEqual([`${FLOW}?since=0`, `${FLOW}?since=${T0}`]);
    const files = await a.read<FlowLine>("flow/s");
    expect(files.map((f) => f[0]?.ids)).toEqual([["a"], ["a"]]);
  });

  it("writes a road with its first speed, and again when it changed, also after a restart", async () => {
    const a = await archive();
    const { now, start } = await flowSetup(a);
    const split = [
      ["primary", "line1"],
      [null, "line2"],
    ];
    const whole = [["primary", "line12"]];
    const b = ["b", 30, 50, 0, [["primary", "line9"]]];
    // the routing graph draws the road in two pieces, in one, and in two again
    let recorder = await start();
    for (const [i, road] of [split, split, whole, split].entries()) {
      if (i === 1) recorder = await start();
      now.flow = [["a", 50, 50, 0, road], ...(i ? [b] : [])];
      now.at = T0 + i * 5 * MIN;
      await recorder.record(now.at);
    }
    const lines = (await a.read<ShapesLine>("shapes/s")).flat();
    expect(lines.map((l) => [(l.t * 1000 - T0) / MIN, l.shapes])).toEqual([
      [0, [["a", split]]],
      [5, [["b", b[4]]]],
      [10, [["a", whole]]],
      [15, [["a", split]]],
    ]);
  });

  it("writes no speeds without their roads", async () => {
    const a = await archive({ maxBytes: 0 });
    const { now, start } = await flowSetup(a);
    now.flow = [["a", 50, 50, 0]];
    await expect((await start()).record(T0)).rejects.toThrow("no room");
    expect(await a.files("flow/s")).toEqual([]);
  });
});

describe("EventsRecorder", () => {
  const event = (id: string, more: Partial<TrafficEvent> = {}) =>
    ({ id, title: id, active: true, updatedAt: "2026-12-24T08:00:00Z", ...more }) as TrafficEvent;

  it("writes what is new or changed and what is gone, without the texts", async () => {
    const a = await archive();
    let answer: [number, TrafficEvent[]] = [
      T0,
      [event("a", { direction: "Eastbound, vehicle B-XY 123" }), event("b")],
    ];
    const { service } = fakeService({
      "/internal/archive/events/s": () => ndjson({ at: answer[0] }, answer[1]),
    });
    const recorder = new EventsRecorder(service, "s", a.writer("events/s"));
    await recorder.record(T0);
    // nothing but the time of the report
    answer = [T0 + 5 * MIN, [event("a", { updatedAt: "2026-12-24T08:05:00Z" }), event("b")]];
    expect(await recorder.record(answer[0])).toBe(true);
    answer = [T0 + 10 * MIN, [event("a", { delayMinutes: 7 }), event("c")]];
    await recorder.record(answer[0]);
    const [lines = []] = await a.read<EventsLine>("events/s");
    expect(lines.map((l) => [l.events.map((e) => e.id), l.gone])).toEqual([
      [["a", "b"], []],
      [["a", "c"], ["b"]],
    ]);
    expect(lines[0]?.events[0]).toEqual({
      id: "a",
      active: true,
      updatedAt: "2026-12-24T08:00:00Z",
    });
  });
});
