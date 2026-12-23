import { TIMETABLE_PUBLISHERS } from "@openwebmap/shared/transit-credits";
import { expect, it } from "vitest";
import { timetableSources } from "./sources.ts";

it("names the timetables' publishers, or links to the page that does when they are too many", () => {
  expect(TIMETABLE_PUBLISHERS.length).toBeGreaterThan(0);
  expect(timetableSources().slice(0, -1)).toEqual(TIMETABLE_PUBLISHERS);
  const [all, motis, ...rest] = timetableSources([]);
  expect(all?.url).toMatch(/^\/api\/transit\/v1\/credits\?lang=[a-z]{2}$/);
  expect(all?.licence).toBeUndefined();
  expect(motis?.name).toBe("MOTIS");
  expect(rest).toEqual([]);
});
