import { describe, expect, it } from "vitest";
import {
  sectionTimes,
  timesAhead,
  tripTimes,
  type Visit,
  visitFrom,
  visitParam,
  waitedS,
  waits,
} from "./visits.ts";

const at = (time: string) => Date.parse(`2026-12-28T${time}:00Z`);
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
/** Three legs of 30 min, two stops between them. */
const legs = [1800, 1800, 1800];
const times = (stops: Array<Visit | null>, when = {}, now = at("08:00")) =>
  tripTimes(legs, [null, ...stops, null], { arriveBy: false, ...when }, now);
const shown = (list: ReturnType<typeof times>) =>
  list.map(({ arrive, leave }) => [arrive, leave].map(clock).join("-"));

describe("tripTimes", () => {
  it("goes on from a stop after the stay there", () => {
    const trip = times([{ stayMin: 45 }, null]);
    expect(shown(trip)).toEqual(["08:00-08:00", "08:30-09:15", "09:45-09:45", "10:15-10:15"]);
    expect(waits(trip)).toEqual([0, 2700, 0, 0]);
    expect(waitedS(trip)).toBe(2700);
  });

  it("waits until the chosen time, or stays longer if it gets there late", () => {
    const leave = (time: string) => shown(times([{ stayMin: 45, leaveAfter: at(time) }, null]))[1];
    expect(leave("10:00")).toBe("08:30-10:00");
    expect(leave("09:00")).toBe("08:30-09:15");
  });

  it("says how late it is at a stop, from a minute on", () => {
    const late = (time: string) => times([null, { arriveBy: at(time) }])[2]?.lateS;
    expect(late("08:48")).toBe(720);
    expect(late("09:00")).toBeUndefined();
  });

  it("leaves in time for the destination and for the stops on the way", () => {
    const when = { arriveBy: true, time: at("12:00") };
    expect(shown(times([{ stayMin: 60 }, null], when))).toEqual([
      "09:30-09:30",
      "10:00-11:00",
      "11:30-11:30",
      "12:00-12:00",
    ]);
    // there by nine: earlier from home, and longer at the stop
    expect(shown(times([{ stayMin: 60, arriveBy: at("09:00") }, null], when))).toEqual([
      "08:30-08:30",
      "09:00-11:00",
      "11:30-11:30",
      "12:00-12:00",
    ]);
    // a stop it may not leave in time makes it late at the destination
    expect(times([{ leaveAfter: at("11:30") }, null], when).at(-1)?.lateS).toBe(1800);
  });

  it("ignores what the start and the destination had as stops", () => {
    const own = { stayMin: 60, leaveAfter: at("20:00"), arriveBy: at("01:00") };
    expect(tripTimes([600], [own, own], { arriveBy: false }, at("08:00"))).toEqual([
      { arrive: at("08:00"), leave: at("08:00") },
      { arrive: at("08:10"), leave: at("08:10") },
    ]);
  });
});

it("a drive under way arrives after the stays ahead", () => {
  const behind = { stayMin: 600 };
  const ahead = (legsS: number[], visits: Array<Visit | null>, reached: number) =>
    shown(timesAhead(2700, legsS, visits, reached, at("08:00")));
  // one stop behind, 15 min to the next
  const now = ["08:00-08:00", "08:15-09:00", "09:30-09:30"];
  expect(ahead(legs, [null, behind, { stayMin: 45 }, null], 1)).toEqual(now);
  // asking for a new route: the trip has only what is ahead already
  expect(ahead(legs, [null, { stayMin: 45 }, null], 1)).toEqual(now);
  expect(ahead(legs, [null, behind, { leaveAfter: at("12:00") }, null], 1).at(-1)).toBe(
    "12:30-12:30",
  );
  // nothing known of the legs, or no stop: what is left
  expect(ahead([], [null, behind, null], 0)).toEqual(["08:00-08:00", "08:45-08:45"]);
});

describe("shared links", () => {
  const visits = [
    null,
    { stayMin: 45, leaveAfter: at("10:00") },
    { arriveBy: at("12:30") },
    { stayMin: 5 },
  ];
  it("keep the visits of the stops on the way", () => {
    const params = new URLSearchParams({
      stay: visitParam(visits, "stayMin"),
      after: visitParam(visits, "leaveAfter"),
      by: visitParam(visits, "arriveBy"),
    });
    expect(Object.fromEntries(params)).toEqual({
      stay: "1-45",
      after: "1-2026-12-28T10:00Z",
      by: "2-2026-12-28T12:30Z",
    });
    expect([1, 2, 3].map((i) => visitFrom(params, i))).toEqual([visits[1], visits[2], undefined]);
  });

  it("leave out what can't be", () => {
    for (const stay of ["", "1", "1-", "1--5", "1-1.5", "1-99999", "11-30", "x"])
      expect(visitFrom(new URLSearchParams({ stay, after: "1-soon" }), 1)).toBeUndefined();
  });
});

describe("sectionTimes", () => {
  it("is at the stops when the connections are, late where one has to be somewhere", () => {
    const sections = [
      { start: at("08:04"), end: at("08:29") },
      { start: at("09:33"), end: at("09:52") },
    ];
    const visits = [null, { arriveBy: at("08:20") }, null];
    const trip = sectionTimes(sections, visits, { arriveBy: true, time: at("09:50") });
    expect(shown(trip)).toEqual(["08:04-08:04", "08:29-09:33", "09:52-09:52"]);
    expect(trip.map((t) => t.lateS)).toEqual([undefined, 540, 120]);
    const free = sectionTimes(sections, [], { arriveBy: false, time: at("08:00") });
    expect(free.map((t) => t.lateS)).toEqual([undefined, undefined, undefined]);
  });
});
