import { expect, test, vi } from "vitest";
import { DEFAULT_ROUTE_OPTIONS } from "../directions/valhalla.ts";
import type { TransitItinerary, TransitPlan } from "../transit/motis.ts";
import { openBetween, planDay, startOf } from "./dayOut.ts";

const ZONE = "Europe/Berlin";
/** A Wednesday, 10:00 in Berlin. */
const NOW = Date.parse("2027-01-13T09:00:00Z");
const at = (time: string) => Date.parse(`${time}+01:00`);

test.each([
  ["nothing said: now, the morning has begun", undefined, NOW, "2027-01-13T10:00"],
  ["early: nobody leaves before nine", undefined, at("2027-01-13T05:00"), "2027-01-13T09:00"],
  ["late in the day: tomorrow", undefined, at("2027-01-13T18:00"), "2027-01-14T09:00"],
  ["Sunday morning", { day: "su" } as const, NOW, "2027-01-17T09:00"],
  ["the weekend", { day: "weekend" } as const, NOW, "2027-01-16T09:00"],
  [
    "there by the hour asked for",
    { day: "tomorrow", at: "14:00" } as const,
    NOW,
    "2027-01-14T13:00",
  ],
  [
    "tomorrow, said in the night",
    { day: "tomorrow" } as const,
    at("2027-01-13T01:30"),
    "2027-01-13T09:00",
  ],
  [
    "open now, early",
    { day: "today", at: "now" } as const,
    at("2027-01-13T06:00"),
    "2027-01-13T06:00",
  ],
  ["open now", { day: "today", at: "now" } as const, NOW, "2027-01-13T10:00"],
])("when a day out begins: %s", (_, time, now, leave) => {
  expect(new Date(startOf(time, 60, now, ZONE).leave).toISOString()).toBe(
    new Date(at(leave)).toISOString(),
  );
});

test("the day after a change of the clocks begins at nine too", () => {
  // the clocks go forward on 2027-03-28
  const { leave, day } = startOf({ day: "tomorrow" }, 60, at("2027-03-27T12:00"), ZONE);
  expect(new Date(leave).toISOString()).toBe("2027-03-28T07:00:00.000Z");
  expect(day).toBe("su");
});

test("half past midnight on Saturday is the night after Saturday", () => {
  const { leave, day } = startOf({ day: "sa", at: "00:30" }, 60, NOW, ZONE);
  expect(new Date(leave).toISOString()).toBe(new Date(at("2027-01-16T23:30")).toISOString());
  expect(day).toBe("sa");
});

test("home by one is in the night after, not before one leaves", async () => {
  const plan = vi.fn(
    async (_: { time: number }) => ({ itineraries: [] }) as unknown as TransitPlan,
  );
  const { signal } = new AbortController();
  for (const back of ["01:00", "00:00", "19:00"])
    await planDay(
      TO,
      { leave: LEAVE, back, timeZone: ZONE },
      DEFAULT_ROUTE_OPTIONS,
      signal,
      plan as never,
    );
  expect(plan.mock.calls.map(([asked]) => asked.time)).toEqual([
    LEAVE,
    at("2027-01-17T01:00"),
    LEAVE,
    at("2027-01-17T00:00"),
    LEAVE,
    at("2027-01-16T19:00"),
  ]);
  // (at half past eight nobody is back by seven, and not the next evening either)
  plan.mockClear();
  const late = at("2027-01-16T20:30");
  const when = { leave: late, back: "19:00", timeZone: ZONE };
  await planDay(TO, when, DEFAULT_ROUTE_OPTIONS, signal, plan as never);
  expect(plan.mock.calls[1]?.[0].time).toBe(at("2027-01-16T19:00"));
});

test.each([
  ["10:00–18:00", "11:00", "16:00", true],
  ["18:00–23:00", "11:00", "16:00", false],
  ["10:00–12:00, 14:00–17:00", "12:30", "13:30", false],
  ["17:00+", "16:00", "18:00", true],
  ["18:00–02:00", "20:00", "24:00", true],
  [undefined, "11:00", "16:00", undefined],
  ["by appointment", "11:00", "16:00", undefined],
])("open while one is there: %s, %s to %s", (hours, from, to, open) => {
  expect(openBetween(hours, from, to)).toBe(open);
});

const trip = (start: string, end: string) =>
  ({ start: at(start), end: at(end), legs: [], transfers: 0 }) as unknown as TransitItinerary;
const TO = { from: [10, 48.4], to: [9.8, 48.5] } as {
  from: [number, number];
  to: [number, number];
};
const LEAVE = at("2027-01-16T09:00");

test("the way there and the last one back before the evening asked for", async () => {
  const plan = vi.fn(
    async ({ arriveBy }: { arriveBy: boolean }) =>
      ({
        itineraries: arriveBy
          ? [
              trip("2027-01-16T16:00", "2027-01-16T17:00"),
              trip("2027-01-16T17:30", "2027-01-16T18:30"),
              trip("2027-01-16T19:00", "2027-01-16T20:00"),
            ]
          : [trip("2027-01-16T09:10", "2027-01-16T10:00")],
      }) as unknown as TransitPlan,
  );
  const signal = new AbortController().signal;
  const when = { leave: LEAVE, back: "19:00", timeZone: ZONE };
  const day = await planDay(TO, when, DEFAULT_ROUTE_OPTIONS, signal, plan as never);
  expect(day?.there.start).toBe(at("2027-01-16T09:10"));
  expect(day?.home?.end).toBe(at("2027-01-16T18:30"));
  expect(plan.mock.calls.map(([asked]) => asked)).toMatchObject([
    { from: TO.from, to: TO.to, time: LEAVE, arriveBy: false },
    { from: TO.to, to: TO.from, time: at("2027-01-16T19:00"), arriveBy: true },
  ]);
});

test("nobody is sent somewhere without a way back unsaid", async () => {
  const plan = async ({ arriveBy }: { arriveBy: boolean }) =>
    ({
      // the only train back leaves before one is there
      itineraries: arriveBy
        ? [trip("2027-01-16T09:30", "2027-01-16T10:30")]
        : [trip("2027-01-16T09:10", "2027-01-16T10:00")],
    }) as unknown as TransitPlan;
  const signal = new AbortController().signal;
  const day = await planDay(
    TO,
    { leave: LEAVE, timeZone: ZONE },
    DEFAULT_ROUTE_OPTIONS,
    signal,
    plan as never,
  );
  expect(day?.there).toBeDefined();
  expect(day?.home).toBeUndefined();
});

test("a way that takes longer than asked is taken only if there is no other, and says so", async () => {
  const slow = trip("2027-01-16T09:05", "2027-01-16T10:40");
  const fast = trip("2027-01-16T10:10", "2027-01-16T11:00");
  const day = (ways: TransitItinerary[]) =>
    planDay(
      TO,
      { leave: LEAVE, withinMin: 60, timeZone: ZONE },
      DEFAULT_ROUTE_OPTIONS,
      new AbortController().signal,
      (async ({ arriveBy }: { arriveBy: boolean }) => ({
        itineraries: arriveBy ? [] : ways,
      })) as never,
    );
  const found = await day([slow, fast]);
  expect(found?.there).toEqual(fast);
  expect(found?.tooLong).toBeUndefined();
  expect(await day([slow])).toEqual({ there: slow, tooLong: true });
});

test("one gets there when it opens, not before", async () => {
  const early = trip("2027-01-16T09:10", "2027-01-16T09:20");
  const plan = vi.fn(
    async ({ time, arriveBy }: { time: number; arriveBy: boolean }) =>
      ({
        itineraries: !arriveBy
          ? [early]
          : time === at("2027-01-16T10:00")
            ? [
                trip("2027-01-16T09:30", "2027-01-16T09:40"),
                trip("2027-01-16T09:45", "2027-01-16T09:55"),
              ]
            : [trip("2027-01-16T22:00", "2027-01-16T22:10")],
      }) as unknown as TransitPlan,
  );
  const signal = new AbortController().signal;
  const there = async (hours: string | undefined) => {
    const when = { leave: LEAVE, timeZone: ZONE, open: { hours, timeZone: ZONE } };
    return (await planDay(TO, when, DEFAULT_ROUTE_OPTIONS, signal, plan as never))?.there.start;
  };
  expect(await there("10:00–18:00")).toBe(at("2027-01-16T09:45"));
  plan.mockClear();
  // open already, or nobody knows
  for (const hours of ["09:20–12:00, 14:00–18:00", "by appointment", undefined])
    expect(await there(hours), hours).toBe(early.start);
  expect(plan).toHaveBeenCalledTimes(6);
});

test("around the corner one walks home", async () => {
  const walk = (start: string, end: string) => ({ itineraries: [], walk: trip(start, end) });
  const plan = async ({ arriveBy }: { arriveBy: boolean }) =>
    (arriveBy
      ? walk("2027-01-16T23:49", "2027-01-16T23:59")
      : walk("2027-01-16T09:00", "2027-01-16T09:10")) as unknown as TransitPlan;
  const when = { leave: LEAVE, timeZone: ZONE };
  const { signal } = new AbortController();
  const day = await planDay(TO, when, DEFAULT_ROUTE_OPTIONS, signal, plan as never);
  expect(day?.home?.end).toBe(at("2027-01-16T23:59"));
});
