import { expect, it } from "vitest";
import { parseTransitCredits, TRANSIT_CREDITS } from "./transit-attribution.ts";

const SNCF = { name: "SNCF", licence: "ODbL", url: "https://sncf.example/" };

it("reads what a server sends", () => {
  const credits = {
    timetables: [SNCF],
    realtime: [SNCF],
    sharing: [SNCF],
    page: "/api/transit/v1/credits",
  };
  expect(parseTransitCredits(credits)).toEqual(credits);
  // too many for a line: only the page
  expect(parseTransitCredits({ timetables: [], realtime: [], page: "/credits" })).toEqual({
    timetables: [],
    realtime: [],
    sharing: TRANSIT_CREDITS.sharing,
    page: "/credits",
  });
});

it("names whose alerts these are when the server is from before that list", () => {
  // (the app's own list: empty while there are too many for a line, then the page names them)
  const { realtime } = parseTransitCredits({ timetables: [SNCF] }) ?? {};
  expect(realtime).toBe(TRANSIT_CREDITS.realtime);
});

it("keeps a name without a usable address or licence, and drops what isn't a name", () => {
  const timetables = [
    { ...SNCF, url: "javascript:alert(1)" },
    { name: "Only a name", licence: { name: "?" }, url: 7 },
    { ...SNCF, name: { a: 1 } },
    { ...SNCF, name: " " },
    "SNCF",
    null,
  ];
  expect(parseTransitCredits({ timetables })?.timetables).toEqual([
    { name: "SNCF", licence: "ODbL" },
    { name: "Only a name", licence: "" },
  ]);
});

it("has no credits when an answer names nobody, and links only the server's own page", () => {
  for (const value of [
    undefined,
    null,
    [],
    "SNCF",
    { timetables: "SNCF" },
    { timetables: [], sharing: [SNCF] },
  ])
    expect(parseTransitCredits(value)).toBeUndefined();
  for (const page of ["//elsewhere.example", "https://elsewhere.example", "/\\elsewhere", 1])
    expect(parseTransitCredits({ timetables: [SNCF], page })?.page).toBeUndefined();
});
