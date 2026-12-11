import { describe, expect, it } from "vitest";
import { DEBOUNCE_MS, MAX_WAIT_MS, searchDelay, stillMatching } from "./asYouType.ts";
import type { Place } from "./photon.ts";

const place = (name: string, address?: string, tags?: Record<string, string>): Place => ({
  id: name,
  name,
  lngLat: [0, 0],
  ...(address ? { address } : {}),
  ...(tags ? { tags } : {}),
});

describe("searchDelay", () => {
  it("searches at once for the first query", () => {
    expect(searchDelay(1000, undefined)).toBe(0);
  });

  it("waits a moment after a key, but searches at least every MAX_WAIT_MS while typing", () => {
    // a key right after a search: the debounce
    expect(searchDelay(1000, 1000)).toBe(DEBOUNCE_MS);
    // keys every 110 ms: the next search goes out MAX_WAIT_MS after the last one
    expect(searchDelay(1220, 1000)).toBe(MAX_WAIT_MS - 220);
    expect(searchDelay(1000 + MAX_WAIT_MS + 50, 1000)).toBe(0);
  });
});

describe("stillMatching", () => {
  const cologne = [
    place("Cologne Cathedral", "Domkloster 4, 50667 Cologne", { name: "Kölner Dom" }),
    place("Kölner Domshop", "Domkloster, Cologne"),
    place("Kölner Zoo", "Riehler Straße 173, Cologne"),
    place("Köln Hauptbahnhof", "Trankgasse, Cologne"),
  ];

  it("shows the results of the query being typed on, narrowed to what still fits", () => {
    expect(stillMatching(cologne, "Kölner D", "Kölner Do").map((p) => p.name)).toEqual([
      "Cologne Cathedral",
      "Kölner Domshop",
    ]);
  });

  it("matches without accents and case", () => {
    expect(stillMatching(cologne, "kolner", "KOLNER ZO").map((p) => p.name)).toEqual([
      "Kölner Zoo",
    ]);
  });

  it("reads the abbreviations the search expands", () => {
    expect(stillMatching(cologne, "Köln", "Köln Hbf").map((p) => p.name)).toEqual([
      "Köln Hauptbahnhof",
    ]);
  });

  it("shows nothing of a query the typed text doesn't continue", () => {
    expect(stillMatching(cologne, "Kölner Dom", "Kölner D")).toEqual([]);
    expect(stillMatching(cologne, "Köln", "Bonn")).toEqual([]);
    expect(stillMatching(cologne, "", "Köln")).toEqual([]);
  });

  it("all of them for their own query, whatever the case", () => {
    expect(stillMatching(cologne, "Kölner D", "kölner d")).toHaveLength(4);
  });
});
