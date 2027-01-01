import { describe, expect, it, vi } from "vitest";
<<<<<<< HEAD
import { evaluateOpeningHours, evaluateOpenStates, placeHours } from "./openingHours.ts";
=======
import {
  evaluateOpeningHours,
  evaluateOpenStates,
  type OpenState,
  placeHours,
  withoutHolidays,
} from "./openingHours.ts";
>>>>>>> t3/search-small-tables

const hours = "Mo-Su 09:00-18:00; PH off";
const amsterdam: [number, number] = [4.9041, 52.3676];
const cologne: [number, number] = [6.9583, 50.9413];
const berlin: [number, number] = [13.405, 52.52];

async function state(lngLat: [number, number], at: string, region = {}) {
  const states = await evaluateOpenStates(
    [{ id: "x", value: hours, lngLat, region }],
    new Date(at),
  );
  return states.get("x")?.state;
}

it("says when the answers have to wait for a download", async () => {
  vi.resetModules();
  const { evaluateOpenStates: evaluate } = await import("./openingHours.ts");
  const pending = vi.fn();
  const at = new Date("2027-04-27T15:59:59Z"); // 17:59:59 in Cologne
  const items = [
    { id: "cafe", value: "Mo-Su 09:00-18:00", lngLat: cologne },
    { id: "shop", value: hours, lngLat: cologne },
    { id: "closed", value: "off", lngLat: amsterdam },
    { id: "winter", value: "Nov-Mar 09:00-18:00", lngLat: cologne },
    { id: "season", value: "Mo-Su 09:00-18:00; Apr-Oct Mo-Su 09:00-20:00", lngLat: cologne },
    { id: "christmas", value: "Mo-Su 09:00-18:00; Dec 24 off", lngLat: cologne },
  ];
<<<<<<< HEAD
  const complete = await evaluate(items, at, pending);
  expect(pending).toHaveBeenCalledTimes(1);
  // it is there now
  expect(await evaluate(items, at, pending)).toEqual(complete);
  expect(pending).toHaveBeenCalledTimes(1);
  expect(complete.get("closed")).toEqual({ state: "closed" });
  expect(complete.get("cafe")).toEqual({ state: "open", nextChange: new Date(2027, 3, 27, 18) });
  expect(complete.get("shop")).toEqual(complete.get("cafe"));
  expect(complete.get("winter")?.state).toBe("closed");
  expect(complete.get("season")).toEqual({ state: "open", nextChange: new Date(2027, 3, 27, 20) });
});
=======
  const pending = evaluate(items, at, (known) => snapshots.push(known));
  expect(snapshots.map((s) => [...s.keys()])).toEqual([["cafe", "closed"]]);
  const complete = await pending;
  const local = new Date(2027, 3, 27, 17, 59, 59);
  // the parser is there now: straight to the complete answer
  expect(await evaluate(items, at, (known) => snapshots.push(known))).toEqual(complete);
  expect(snapshots).toEqual([
    new Map([
      ["cafe", complete.get("cafe")],
      ["closed", { state: "closed", at: local }],
    ]),
  ]);
  expect(complete.get("cafe")).toEqual({
    state: "open",
    at: local,
    nextChange: new Date(2027, 3, 27, 18),
  });
  expect(complete.get("shop")).toEqual(complete.get("cafe"));
  expect(complete.get("winter")?.state).toBe("closed");
  expect(complete.get("season")).toEqual({
    state: "open",
    at: local,
    nextChange: new Date(2027, 3, 27, 20),
  });
}, 60_000);
>>>>>>> t3/search-small-tables

describe("opening hours on public holidays", () => {
  it("uses the holidays of the country the place is in", async () => {
    // King's Day: closed in Amsterdam, a normal Tuesday in Cologne
    expect(await state(amsterdam, "2027-04-27T12:00:00+02:00")).toBe("closed");
    expect(await state(cologne, "2027-04-27T12:00:00+02:00")).toBe("open");
    // German Unity Day is no holiday in the Netherlands
    expect(await state(amsterdam, "2028-10-03T12:00:00+02:00")).toBe("open");
    expect(await state(cologne, "2028-10-03T12:00:00+02:00")).toBe("closed");
  });
  it("uses the German state's own holidays when the state is known", async () => {
    // Corpus Christi: a holiday in North Rhine-Westphalia, not in Berlin
    const day = "2027-05-27T12:00:00+02:00";
    expect(await state(cologne, day, { state: "North Rhine-Westphalia" })).toBe("closed");
    expect(await state(berlin, day, { state: "Berlin" })).toBe("open");
  });
});

describe("opening hours on the place's clock", () => {
  it("uses Berlin Zoo's winter hours across New Year and skips the missing March 25", async () => {
    // OSM way 9393789, also checked on Android in SimpleHoursTest.
    const value =
      "Oct 28-Feb 25 Mo-Su,PH 09:00-16:30; Feb 26-Mar 24 Mo-Su,PH 09:00-18:00; " +
      "Mar 26-Sep 22 Mo-Su,PH 09:00-18:30; Sep 23-Oct 27 Mo-Su,PH 09:00-18:00";
    for (const [at, state, next] of [
      ["2026-12-20T10:35", "open", "2026-12-20T16:30"],
      ["2026-12-20T16:30", "closed", "2026-12-21T09:00"],
      ["2027-01-01T10:00", "open", "2027-01-01T16:30"],
      ["2027-02-26T10:00", "open", "2027-02-26T18:00"],
      ["2027-03-24T18:00", "closed", "2027-03-26T09:00"],
    ] as const) {
      const states = await evaluateOpenStates(
        [{ id: "zoo", value, lngLat: berlin }],
        new Date(`${at}+01:00`),
      );
      expect(states.get("zoo")).toEqual({ state, at: new Date(at), nextChange: new Date(next) });
    }
  });

  it("is open at 13:00 in Cologne also for someone in Los Angeles", async () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    try {
      // Wednesday 12:00 UTC = 13:00 in Cologne, 04:00 in Los Angeles
      const at = new Date("2026-11-25T12:00:00Z");
      const states = await evaluateOpenStates(
        [{ id: "cafe", value: "Mo-Fr 09:00-17:00", lngLat: [6.95, 50.94] }],
        at,
      );
      expect(states.get("cafe")?.state).toBe("open");
      // shown as the place's own time
      expect(states.get("cafe")?.nextChange?.getHours()).toBe(17);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("nights past midnight", () => {
  const bar = "Tu-Th 18:00-01:00; Fr-Sa 18:00-02:00";
  const tuesdayOff = "Mo-Su 18:00-02:00; Tu off";

  it("belong to the day they begin on, in lists", async () => {
    for (const [value, at, state, next] of [
      [bar, "2027-01-07T19:00", "open", "2027-01-08T01:00"],
      [bar, "2027-01-08T00:30", "open", "2027-01-08T01:00"],
      [bar, "2027-01-08T01:00", "closed", "2027-01-08T18:00"],
      [tuesdayOff, "2027-01-04T19:00", "open", "2027-01-05T02:00"],
      [tuesdayOff, "2027-01-06T00:30", "closed", "2027-01-06T18:00"],
      [
        "Mo-Fr 09:00-18:00; Sa 09:00-14:00; PH off",
        "2027-01-08T19:00",
        "closed",
        "2027-01-09T09:00",
      ],
      // Christmas Day, by its name only until midnight
      ["Mo-Fr 17:00-23:00; Sa,Su,PH 12:00-02:00", "2026-12-25T19:00", "open", "2026-12-26T02:00"],
      // nothing in the next eight days
      ["Jan 1 18:00-02:00; Jan 2 off", "2027-01-02T01:00", "open", "2027-01-02T02:00"],
      ["Jan 1 18:00-02:00; Jan 2 off", "2027-01-02T03:00", "closed", undefined],
    ] as const) {
      const states = await evaluateOpenStates(
        [{ id: "bar", value, lngLat: cologne }],
        new Date(`${at}+01:00`),
      );
      expect(states.get("bar"), `${value} ${at}`).toEqual({
        state,
        at: new Date(at),
        ...(next ? { nextChange: new Date(next) } : {}),
      });
    }
  });

  it("belong to the day they begin on, on the card", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2027-01-08T00:30+01:00"));
      const info = await evaluateOpeningHours(bar, cologne);
      expect(info).toMatchObject({ state: "open", nextChange: new Date("2027-01-08T01:00") });
      // Friday: the end of Thursday's night, and its own until midnight
      expect(info?.week.map((d) => d.ranges.split(", ").length)).toEqual([2, 2, 1, 1, 1, 2, 2]);
      expect(info?.week[0]?.ranges).toMatch(/^12:00 AM–1:00 AM, 6:00 PM–24:00$/);
      expect(info?.week[3]?.ranges).toBe("–");
      // Wednesday, after the Tuesday off
      vi.setSystemTime(new Date("2027-01-06T00:30+01:00"));
      const closed = await evaluateOpeningHours(`${tuesdayOff} "Ruhetag"`, cologne);
      expect(closed).toMatchObject({ state: "closed", nextChange: new Date("2027-01-06T18:00") });
      expect(closed?.comment).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the week the clocks change", () => {
  it("offers Sunday 03:00 once in local time and skips the spring gap", () => {
    // Saturday in UTC, already Sunday at the place.
    const days = placeHours("Europe/Berlin", Date.parse("2026-03-28T23:15Z"));
    expect(days).toHaveLength(7);
    expect(days[0]?.has(2)).toBe(false);
    expect(days[0]?.get(3)).toBe(Date.parse("2026-03-29T01:00Z"));
    expect(days[1]?.get(2)).toBe(Date.parse("2026-03-30T00:00Z"));
    const autumn = placeHours("Europe/Berlin", Date.parse("2026-10-25T22:30Z"));
    expect(autumn[0]?.size).toBe(24);
    expect(autumn[0]?.get(3)).toBe(Date.parse("2026-10-25T02:00Z"));
  });

  it("counts the hours of the place", () => {
    // both change at 01:00 UTC: Lisbon skips 01:00, Helsinki 03:00
    const saturday = Date.parse("2027-03-28T00:15Z");
    const lisbon = placeHours("Europe/Lisbon", saturday)[0];
    expect([...(lisbon?.keys() ?? [])].slice(0, 3)).toEqual([0, 2, 3]);
    expect(lisbon?.get(0)).toBe(Date.parse("2027-03-28T00:00Z"));
    const helsinki = placeHours("Europe/Helsinki", saturday)[0];
    expect([...(helsinki?.keys() ?? [])].slice(0, 5)).toEqual([0, 1, 2, 4, 5]);
    expect(helsinki?.get(0)).toBe(Date.parse("2027-03-27T22:00Z"));
    // the Azores skip midnight: that Sunday starts at 01:00
    const azores = placeHours("Atlantic/Azores", Date.parse("2027-03-27T12:00Z"));
    expect([...(azores[1]?.keys() ?? [])].slice(0, 2)).toEqual([1, 2]);
    expect(azores[1]?.get(1)).toBe(Date.parse("2027-03-28T01:00Z"));
  });

  it("lists seven different days", async () => {
<<<<<<< HEAD
    const tz = process.env.TZ;
    process.env.TZ = "Europe/Berlin";
=======
    vi.stubEnv("TZ", "Europe/Berlin");
>>>>>>> t3/search-small-tables
    vi.useFakeTimers({ toFake: ["Date"] });
    // Friday before the end of summer time (Sunday 25 October 2026)
    vi.setSystemTime(new Date("2026-10-23T10:00:00+02:00"));
    try {
      const info = await evaluateOpeningHours("Mo-Su 09:00-17:00; PH off", [6.95, 50.94]);
      const labels = info?.week.map((d) => d.label) ?? [];
      expect(new Set(labels).size).toBe(7);
      expect(info?.week.every((d) => d.ranges !== "–" || d.label)).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("takes the clock of each place, also in one list", async () => {
    // Wednesday 08:30 UTC: 08:30 in Lisbon, 09:30 in Cologne, 10:30 in Helsinki
    const at = new Date("2026-11-25T08:30:00Z");
    const list = (value: string) =>
      evaluateOpenStates(
        [
          { id: "lisbon", value, lngLat: [-9.14, 38.72] },
          { id: "cologne", value, lngLat: [6.95, 50.94] },
          { id: "helsinki", value, lngLat: [24.94, 60.17] },
        ],
        at,
      );
    const open = async (value: string) =>
      [...(await list(value))].flatMap(([id, { state }]) => (state === "open" ? [id] : []));
    expect(await open("Mo-Fr 09:00-10:00")).toEqual(["cologne"]);
    expect(await open("Mo-Fr 10:00-18:00")).toEqual(["helsinki"]);
    expect(await open("Mo-Fr 09:00-18:00; PH off")).toEqual(["cologne", "helsinki"]);
  });
});

describe("opening hours where no holidays are known", () => {
  it("reads the rest of the value", async () => {
    const at = "2027-04-27T12:00:00+02:00";
    const london: [number, number] = [-0.1276, 51.5072];
    expect(await state(london, at)).toBe("open");
    // at sea, or without the borders: no country
    expect(await state([4, 56], at)).toBe("open");
  });
});
