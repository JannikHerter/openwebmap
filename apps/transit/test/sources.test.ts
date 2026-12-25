import type { FeedsResponse } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server.ts";
import { transitSources } from "../src/sources.ts";
import { FakeMotis, FakeValhalla } from "./fakes.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const DAY = 86_400;

/** A realtime feed as RtRelay.status() has it, last confirmed `age` seconds ago (null: never). */
const rt = (id: string, age: number | null, feedAge = age) => ({
  id,
  host: "rt.example.org",
  served: age !== null && age < 600,
  bytes: 100,
  confirmedAgeS: age,
  changedAgeS: age,
  feedAgeS: feedAge,
  ok: 1,
  failed: 0,
  ...(age === null ? { error: "HTTP 404" } : {}),
});
const ageOf = (iso: string | undefined) => (iso ? (NOW - Date.parse(iso)) / 1000 : undefined);

describe("transitSources", () => {
  it("has a line for a country's own feed, with the time in its data", () => {
    const [nl, de] = transitSources([rt("nl-1", 30, 90), rt("de-1", null)], undefined, NOW);
    expect(nl).toMatchObject({ id: "realtime-nl-1", country: "NL", itemCount: 1 });
    expect([ageOf(nl?.lastSuccessAt), ageOf(nl?.dataAt)]).toEqual([30, 90]);
    expect(de).toMatchObject({ id: "realtime-de-1", itemCount: 0, lastError: "HTTP 404" });
    expect(de).not.toHaveProperty("lastSuccessAt");
  });

  it("ages the operators' line of a country once more than half of them have stopped", () => {
    const line = (...ages: Array<number | null>) =>
      transitSources(
        ages.map((a, i) => rt(`fr-operator-${i}`, a)),
        undefined,
        NOW,
      )[0];
    const half = line(30, 60, null, 5 * DAY);
    expect(half).toMatchObject({ id: "realtime-fr-operators", itemCount: 2, feedCount: 4 });
    expect(half?.lastError).toBe("no current data: fr-operator-2, fr-operator-3");
    expect(ageOf(half?.lastSuccessAt)).toBe(60);
    expect(ageOf(line(30, 3 * DAY, null, 5 * DAY)?.lastSuccessAt)).toBe(3 * DAY);
    expect(line(30, null, null)).not.toHaveProperty("lastSuccessAt");
  });

  it("counts an operator that sends the same old file as stopped", () => {
    const [fr] = transitSources([rt("fr-a-1", 20, 14 * DAY)], undefined, NOW);
    expect(ageOf(fr?.lastSuccessAt)).toBe(14 * DAY);
  });

  it("has one line for the shared vehicles, and none without feeds", () => {
    const feed = (feedId: string, lastUpdate?: string) => ({
      feedId,
      vehicles: 1,
      stations: 1,
      zones: 0,
      ...(lastUpdate ? { lastUpdate } : { stale: true as const }),
    });
    const at = "2026-12-24T11:59:00.000Z";
    expect(transitSources(undefined, [feed("a", at), feed("b")], NOW)).toMatchObject([
      { id: "sharing", itemCount: 1, feedCount: 2, lastSuccessAt: at },
    ]);
    expect(transitSources(undefined, [], NOW)).toEqual([]);
  });

  it("is what /v1/sources answers", async () => {
    const app = createApp({
      motis: new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis(),
      valhalla: new FakeValhalla([]),
      maxPrePostS: 1800,
      maxDirectS: 7200,
      realtime: { get: () => ({ status: 404 }), status: () => [rt("nl-1", 30)] },
    });
    const { sources } = (await (await app.request("/api/v1/sources")).json()) as FeedsResponse;
    expect(sources.map((s) => s.id)).toEqual(["realtime-nl-1"]);
  });
});
