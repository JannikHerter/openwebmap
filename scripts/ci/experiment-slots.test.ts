// Which slots an experiment on GitHub's runners gets, and that every workflow asks for one.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  type Booking,
  bookingName,
  chooseSlots,
  currentBookings,
  nightLeft,
  parseBooking,
} from "./experiment-slots.ts";

const NOON = Date.parse("2026-12-24T11:00:00Z");
const MIDNIGHT = Date.parse("2026-12-23T23:00:00Z");
const booking = (slots: number[], minutes: number, at = NOON): Booking => ({ at, slots, minutes });

it("gives each job a free slot, then the ones that are free first", () => {
  expect(chooseSlots([], 3, 60, NOON)).toEqual([2, 3, 4]);
  expect(
    chooseSlots([booking([2, 3], 200), booking([4], 30), booking([5], 80)], 2, 60, NOON),
  ).toEqual([4, 5]);
  // by day never more than five, however many jobs one run has
  expect(new Set(chooseSlots([], 20, 60, NOON))).toEqual(new Set([2, 3, 4, 5]));
});

it("adds up what waits for a slot, and counts a run that takes longer than it said", () => {
  const waiting = [
    booking([2], 60),
    booking([2], 60),
    booking([3], 90),
    booking([4], 100),
    booking([5], 100),
  ];
  expect(chooseSlots(waiting, 1, 60, NOON)).toEqual([3]);
  const overdue = [
    booking([2], 10, NOON - 3 * 3600_000),
    booking([3], 1),
    booking([4], 1),
    booking([5], 1),
  ];
  expect(chooseSlots(overdue, 1, 60, NOON)).toEqual([2]);
  expect(chooseSlots(overdue.slice(0, 1), 1, 60, NOON)).toEqual([3]);
});

it("keeps a slot for short jobs", () => {
  const long = [2, 3, 4, 5].map((slot) => booking([slot], 200));
  expect(chooseSlots(long, 1, 15, NOON)).toEqual([1]);
  expect(chooseSlots(long, 1, 60, NOON)).toEqual([2]);
});

it("has more slots at night, for what ends before the morning", () => {
  expect(nightLeft(NOON)).toBe(0);
  expect(nightLeft(MIDNIGHT)).toBe(7 * 60);
  expect(new Set(chooseSlots([], 12, 60, MIDNIGHT)).size).toBe(11);
  expect(new Set(chooseSlots([], 12, 8 * 60, MIDNIGHT)).size).toBe(4);
});

it("reads its own bookings and no other artifact", () => {
  expect(parseBooking(bookingName({ slots: [2, 11], minutes: 45 }), NOON)).toEqual(
    booking([2, 11], 45),
  );
  expect(parseBooking("web-dist", NOON)).toBeUndefined();
});

// 2026-12-27, 22:05:32: the run that booked slot 4 nine seconds before was in no list by status
it("sees the booking of a run whose next job is just starting", async () => {
  const at = "2026-12-27T22:05:23Z";
  const answers: Record<string, unknown> = {
    "runs?per_page=100": {
      workflow_runs: [
        { id: 52178472064, status: "in_progress" }, // itself
        { id: 52178471109, status: "in_progress" },
        { id: 52178000000, status: "completed" },
      ],
    },
    "runs?status=in_progress&per_page=100": {
      workflow_runs: [
        { id: 52178472064, status: "in_progress" },
        { id: 52170000000, status: "in_progress" }, // older than the newest page
      ],
    },
    "runs?status=queued&per_page=100": { workflow_runs: [] },
    "runs?status=pending&per_page=100": { workflow_runs: [] },
    "runs?status=waiting&per_page=100": { workflow_runs: [] },
    "runs/52178472064/artifacts?per_page=100": { artifacts: [] },
    "runs/52178471109/artifacts?per_page=100": {
      artifacts: [{ name: "experiment-slots_4_250", created_at: at }],
    },
    "runs/52170000000/artifacts?per_page=100": {
      artifacts: [{ name: "experiment-slots_3_350", created_at: at }],
    },
  };
  vi.stubGlobal("fetch", async (url: string) => {
    const path = url.split("/actions/")[1] ?? "";
    return path in answers ? Response.json(answers[path]) : new Response(path, { status: 404 });
  });
  try {
    const bookings = await currentBookings();
    expect(bookings.toSorted((a, b) => (a.slots[0] ?? 0) - (b.slots[0] ?? 0))).toEqual([
      booking([3], 350, Date.parse(at)),
      booking([4], 250, Date.parse(at)),
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

// The runners are shared (docs/development.md#experiments-on-githubs-runners).
it("every workflow is a known one or takes experiment slots", () => {
  const known = [
    "android-perf.yml",
    "android-ui.yml",
    "ci.yml",
    "maplibre.yml",
    "merge-train.yml",
    "outside-check.yml",
    "quickstart.yml",
    "region-data.yml",
    "security-scan.yml",
    "street-weather-record.yml",
    "transit-import.yml",
    "web-e2e.yml",
    "web-perf.yml",
  ];
  const folder = join(import.meta.dirname, "../../.github/workflows");
  const others = readdirSync(folder).filter(
    (name) =>
      !known.includes(name) &&
      !readFileSync(join(folder, name), "utf8").includes("/experiment-slots.yml"),
  );
  expect(
    others,
    "an experiment takes slots; a workflow that stays goes into the list above",
  ).toEqual([]);
});
