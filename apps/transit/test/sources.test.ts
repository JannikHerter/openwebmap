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
    const [nl, de] = transitSources(
      [rt("nl-1", 30, 90), rt("de-1", null)],
      undefined,
      undefined,
      NOW,
    );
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
    const [fr] = transitSources([rt("fr-a-1", 20, 14 * DAY)], undefined, undefined, NOW);
    expect(ageOf(fr?.lastSuccessAt)).toBe(14 * DAY);
  });

  describe("of the shared vehicles", () => {
    const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
    const feed = (feedId: string, liveAgeS?: number, more: object = {}) => ({
      feedId,
      vehicles: 0,
      stations: 1,
      zones: 0,
      lastUpdate: ago(1),
      ...(liveAgeS !== undefined && { liveAt: ago(liveAgeS) }),
      ...more,
    });
    const lines = (feeds: Array<ReturnType<typeof feed>>) => {
      const hosts = new Map(feeds.map((f) => [f.feedId, f.feedId.replace(/\d+$/, "")]));
      return transitSources(undefined, feeds, hosts, NOW);
    };

    it("has a line per operator with several systems, and one for the others", () => {
      const all = lines(["a.eu1", "b.eu1", "a.eu2", "a.eu3", "c.eu1"].map((id) => feed(id, 60)));
      expect(all.map((s) => [s.id, s.itemCount, s.feedCount])).toEqual([
        ["sharing-a.eu", 3, 3],
        ["sharing-others", 2, 2],
      ]);
      expect(transitSources(undefined, [], undefined, NOW)).toEqual([]);
    });

    it("doesn't call a system dead because nobody looked at it for hours", () => {
      const [a] = lines([1, 2, 3].map((i) => feed(`a.eu${i}`, 7 * 3600, { idle: true })));
      expect(a).toMatchObject({ itemCount: 3, maxAgeS: DAY });
      expect(a).not.toHaveProperty("lastError");
      expect(ageOf(a?.lastSuccessAt)).toBe(7 * 3600);
    });

    it("counts one without vehicles and stations as failed, and one that has stopped", () => {
      const [a] = lines([
        feed("a.eu1", 60),
        feed("a.eu2"),
        feed("a.eu3", 2 * DAY, { idle: true }),
        feed("a.eu4", 2000, { stale: true }),
        feed("a.eu5"),
      ]);
      expect(a).toMatchObject({ itemCount: 1, feedCount: 5 });
      expect(a?.lastError).toBe("no current data: a.eu2, a.eu3, a.eu4, a.eu5");
      expect(ageOf(a?.lastSuccessAt)).toBe(2 * DAY);
      expect(lines([feed("a.eu1")])[0]).not.toHaveProperty("lastSuccessAt");
    });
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
