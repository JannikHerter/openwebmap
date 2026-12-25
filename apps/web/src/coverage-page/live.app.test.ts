// @vitest-environment page
// The page /coverage with what the running services say about it.
import type { FeedStatus } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import { type CountryCoverage, type Language, page } from "../../coverage-page.ts";
import { ago, freshness, start } from "./live.ts";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const feed = (over: Partial<FeedStatus>): FeedStatus =>
  ({
    id: "x",
    name: "X",
    country: "NL",
    provides: ["flow"],
    pollIntervalS: 300,
    ...over,
  }) as FeedStatus;

const country = (code: string, topics: CountryCoverage["topics"], feedsOf = code) => ({
  country: code,
  feedsOf,
  topics,
});
const ROWS: CountryCoverage[] = [
  country("nl", [
    { topic: "Timetables", cell: "whole", note: undefined },
    { topic: "Speeds", cell: "whole", note: undefined },
    { topic: "Charging", cell: "whole", note: undefined },
  ]),
  country("lu", [
    { topic: "Timetables", cell: "whole", note: undefined },
    { topic: "Speeds", cell: "part", note: { places: ["motorways"] } },
    { topic: "Charging", cell: undefined, note: undefined },
  ]),
];

/** The page as the server sends it, then live.ts with these answers (none: an older server's page). */
async function open(answers: Record<string, unknown>, { lang = "en", address = "/coverage" } = {}) {
  history.replaceState(null, "", address);
  const text = page(ROWS, lang as Language);
  document.documentElement.lang = lang;
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(text)?.[1] ?? "";
  vi.stubGlobal("fetch", async (path: string) =>
    path in answers ? Response.json(answers[path]) : new Response("<!doctype html>"),
  );
  await start(NOW);
}
const row = (code: string, topic: string) =>
  [...document.querySelectorAll(`#${code} li`)]
    .find((li) => li.querySelector("b")?.textContent === topic)
    ?.textContent?.replace(/\s+/g, " ");
const shown = () =>
  [...document.querySelectorAll<HTMLDetailsElement>("#countries > details")]
    .filter((d) => !d.hidden)
    .map((d) => [d.id, d.open]);

test("a feed is as fresh as its data, and counts as dead by its own rule", () => {
  const at = (feeds: FeedStatus[], kind = "flow") => freshness(feeds, "nl", kind, NOW);
  const fresh = feed({ lastSuccessAt: minutesAgo(1), dataAt: minutesAgo(3) });
  expect(at([fresh])).toEqual({ at: NOW - 3 * 60_000, quiet: [] });
  // answers, but always with the same old data
  const stuck = { lastSuccessAt: minutesAgo(1), dataAt: minutesAgo(90), maxDataAgeS: 3600 };
  expect(at([feed(stuck)])).toEqual({ quiet: ["X"] });
  expect(at([feed({ lastSuccessAt: minutesAgo(90), maxAgeS: 3600 })])).toEqual({ quiet: ["X"] });
  expect(at([fresh, feed({ name: "Y", lastError: "HTTP 503" })])?.quiet).toEqual(["Y"]);
  // where the chargers stand, asked once a day, hides nothing about which are free
  const list = feed({ name: "List", pollIntervalS: 86_400, lastSuccessAt: minutesAgo(5) });
  expect(at([list, feed({ lastSuccessAt: minutesAgo(1200) })])?.at).toBe(NOW - 1200 * 60_000);
  expect(at([list, feed({ lastError: "HTTP 503" })])).toEqual({ quiet: ["X"] });
  expect(at([list])?.at).toBe(NOW - 5 * 60_000);
  // not asked yet, another country's, another kind's: nobody knows
  expect(at([feed({})])).toBeUndefined();
  expect(at([{ ...fresh, country: "BE" }])).toBeUndefined();
  expect(at([fresh], "charging")).toBeUndefined();
  // one feed for all countries
  expect(at([{ ...fresh, country: "EU" }])?.at).toBe(NOW - 3 * 60_000);
});

test("ages in words, the date after a day", () => {
  expect(ago(NOW - 3 * 60_000, NOW, "en")).toBe("3 minutes ago");
  expect(ago(NOW - 119 * 60_000, NOW, "en")).toBe("1 hour ago");
  expect(ago(NOW - 3 * 86_400_000, NOW, "de")).toBe("22. Dezember 2026");
});

test("the page says the map's date, how fresh the feeds are and what is out of order", async () => {
  await open({
    "/tiles/region.json": { version: "20261223", countries: ["lu", "nl"] },
    "/api/traffic/v1/sources": {
      sources: [
        feed({ lastSuccessAt: minutesAgo(2) }),
        feed({ name: "CITA", country: "LU", lastError: "HTTP 500" }),
      ],
    },
    "/api/transit/v1/credits?format=json": {
      files: [
        { country: "nl", updated: "2026-12-20" },
        { country: "nl", updated: "2026-12-24" },
      ],
    },
  });
  expect(document.getElementById("map-date")?.hidden).toBe(false);
  expect(document.querySelector("#map-date time")?.getAttribute("datetime")).toBe("2026-12-23");
  expect(row("nl", "Live traffic")).toContain("Updated 2 minutes ago");
  expect(row("lu", "Live traffic")).toMatch(/Only: motorways.*No current data/);
  expect(row("nl", "Public transport timetables")).toMatch(/files are from Dec 20\D+24, 2026/);
  expect(row("lu", "Public transport timetables")).toContain("No current data");
  // this service gave no answer
  expect(row("nl", "Available charging stations")).not.toMatch(/Updated|No current/);
});

test("with an older server the page stays as the build wrote it", async () => {
  await open({});
  expect(document.getElementById("map-date")?.hidden).toBe(true);
  expect(document.querySelectorAll(".live")).toHaveLength(0);
  expect(document.getElementById("count")?.textContent).toBe("2");
});

test("one country at a time: from the address, else from the browser's language, or all", async () => {
  await open({}, { address: "/coverage#lu" });
  expect(shown()).toEqual([["lu", true]]);
  const select = document.querySelector("select") as HTMLSelectElement;
  select.value = "";
  select.dispatchEvent(new Event("change"));
  expect(shown().map(([, open]) => open)).toEqual([false, false]);
  expect(location.hash).toBe("");
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["pt-BR", "nl"]);
  await open({});
  expect(shown()).toEqual([["nl", true]]);
});

test("a server for one country names only that", async () => {
  await open({ "/tiles/region.json": { version: "x", countries: ["nl"] } });
  expect(document.getElementById("count")?.textContent).toBe("1");
  expect(document.getElementById("topics")).toBeNull();
  expect(shown().map(([id]) => id)).toEqual(["nl"]);
  expect(document.getElementById("map-date")?.hidden).toBe(true);
});
