// @vitest-environment page
import { expect, test } from "vitest";
import { openApp, screen, waitFor } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import connections from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import board from "./fixtures/stoptimes-koeln-hbf.json" with { type: "json" };

const PLAN = "/api/transit/v6/plan";
const KOELN = "/?dir=6.9583,50.9430;6.7942,51.2199&names=A|B&mode=transit";
const LOCAL_NOTE = "Zeiten in der Ortszeit der jeweiligen Haltestelle.";
type At = { lon: number; lat: number };

/** A recorded answer with all its places moved: the same trains on another clock. */
function moved<T>(value: T, move: (at: At) => At): T {
  if (Array.isArray(value)) return value.map((v) => moved(v, move)) as T;
  if (typeof value !== "object" || value === null) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) copy[key] = moved(v, move);
  const { lon, lat } = copy;
  return (
    typeof lon === "number" && typeof lat === "number" ? { ...copy, ...move({ lon, lat }) } : copy
  ) as T;
}

/** On a device in Germany: the first connection's times in the list and its stops' times. */
async function openPlan(plan: typeof connections, url = KOELN) {
  const app = await openApp(url, {
    // German: 24-hour times
    stored: { language: "de" },
    timeZone: "Europe/Berlin",
    now: "2026-11-20T17:45:00Z",
    routes: { ...driveRoutes, [PLAN]: plan },
  });
  await waitFor(() => expect(app.$(".itinerary-option")).not.toBeNull());
  return {
    ...app,
    times: app.$(".itinerary-option .itinerary-times")?.textContent ?? "",
    stops: app
      .$$(".legs .leg-stop-time")
      .map((el) => el.textContent?.match(/\d\d:\d\d/g)?.at(-1) ?? ""),
  };
}

/** "18:40" some hours on. */
const later = (time: string, hours: number) =>
  time.replace(/^\d\d/, (h) => String((Number(h) + hours + 24) % 24).padStart(2, "0"));

test("a connection shows the clock of its stops, not the phone's", async () => {
  const here = await openPlan(connections);
  expect(here.times).toMatch(/^\d\d:\d\d – \d\d:\d\d$/);
  expect(here.stops.length).toBeGreaterThan(2);
  expect(document.body.textContent).not.toContain("Ortszeit");
  const [start = "", end = ""] = here.times.split(" – ");

  const finland = moved(connections, ({ lon, lat }) => ({ lon: lon + 18, lat: lat + 10 }));
  const there = await openPlan(
    finland,
    "/?dir=24.9583,60.9430;24.7942,61.2199&names=A|B&mode=transit",
  );
  expect(there.times).toBe(`${later(start, 1)} – ${later(end, 1)} Ortszeit`);
  expect(there.stops).toEqual(here.stops.map((time) => later(time, 1)));
  expect(screen.queryByText(LOCAL_NOTE)).not.toBeNull();
});

test("a trip into another zone leaves on one clock and arrives on the other", async () => {
  const here = await openPlan(connections);
  const [start = "", end = ""] = here.times.split(" – ");
  // Düsseldorf's end of the trip lies in Portugal
  const across = moved(connections, ({ lon, lat }) =>
    lat > 51.1 ? { lon: lon - 15.5, lat: lat - 12 } : { lon, lat },
  );
  const there = await openPlan(across);
  expect(there.times).toBe(`${start} – ${later(end, -1)} Ortszeit`);
  expect(there.stops[0]).toBe(here.stops[0]);
  expect(there.stops.at(-1)).toBe(later(here.stops.at(-1) ?? "", -1));
});

test("the days of the connections are the days where they leave", async () => {
  // around midnight in Finland, while it is still the evening before in Germany
  const plan = structuredClone(connections);
  const times = ["2026-11-20T21:30:00Z", "2026-11-20T21:40:00Z", "2026-11-20T22:15:00Z"];
  times.forEach((startTime, i) => {
    Object.assign(plan.itineraries[i] ?? {}, { startTime });
  });
  const at = "&at=2026-11-20T22:05:00Z";
  const here = await openPlan(plan, KOELN + at);
  expect(here.$$(".route-date")).toHaveLength(0);

  const there = await openPlan(
    moved(plan, ({ lon, lat }) => ({ lon: lon + 18, lat: lat + 10 })),
    `/?dir=24.9583,60.9430;24.7942,61.2199&names=A|B&mode=transit${at}`,
  );
  expect(there.$$(".route-date").map((el) => el.textContent)).toEqual([
    "Freitag, 20. November",
    "Samstag, 21. November",
  ]);
  const summary = there.$(".route-summary")?.textContent;
  expect(summary).toContain("Fr., 20. Nov., 23:30 – ");
  expect(summary).toContain("Ortszeit");
});

test("a time chosen for a trip in Portugal is that time there", async () => {
  const app = await openPlan(
    connections,
    "/?dir=-9.14,38.72;-8.61,41.15&names=A|B&mode=transit&at=2027-01-12T07:00:00Z",
  );
  expect(screen.getByLabelText<HTMLInputElement>("Datum und Uhrzeit").value).toBe(
    "2027-01-12T07:00",
  );
  const asked = app.asked(PLAN)[0]?.searchParams.get("time") ?? "";
  expect(Date.parse(asked)).toBe(Date.parse("2027-01-12T07:00Z"));
});

test("the departures of a stop are on its clock", async () => {
  const open = async (lon: number, lat: number, answer: object) => {
    const app = await openApp(`/?place=${lon},${lat}&name=Station&cat=railway=station`, {
      stored: { language: "de" },
      timeZone: "Europe/Berlin",
      now: "2026-11-20T16:00:00Z",
      routes: { ...driveRoutes, "/api/transit/v6/stoptimes": answer },
    });
    await waitFor(() => expect(app.$(".departure-time")).not.toBeNull());
    return app.$$(".departure-time").map((el) => el.textContent?.slice(0, 5) ?? "");
  };
  const here = await open(6.9583, 50.943, board);
  expect(here[0]).toMatch(/^\d\d:\d\d$/);
  const there = await open(
    24.9583,
    60.943,
    moved(board, ({ lon, lat }) => ({ lon: lon + 18, lat: lat + 10 })),
  );
  expect(there).toEqual(here.map((time) => later(time, 1)));
  expect(screen.queryByText(LOCAL_NOTE)).not.toBeNull();
});
