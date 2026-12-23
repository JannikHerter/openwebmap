import { TIMETABLE_PUBLISHERS } from "@openwebmap/shared/transit-credits";
import { expect, it } from "vitest";
import { timetableSources } from "./sources.ts";

it("names the timetables' publishers it knows and always links to the server's page with all of them", () => {
  expect(TIMETABLE_PUBLISHERS.length).toBeGreaterThan(0);
  expect(timetableSources().slice(0, -2)).toEqual(TIMETABLE_PUBLISHERS);
  // (none when they are too many for a line)
  const [all, motis, ...rest] = timetableSources([]);
  expect(timetableSources().slice(-2)).toEqual([all, motis]);
  expect(all?.url).toMatch(/^\/api\/transit\/v1\/credits\?lang=[a-z]{2}$/);
  expect(all?.licence).toBeUndefined();
  expect(motis?.name).toBe("MOTIS");
  expect(rest).toEqual([]);
});
