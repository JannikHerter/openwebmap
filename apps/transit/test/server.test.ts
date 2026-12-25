import { RateLimiter } from "@openwebmap/shared/limits";
import { parseTransitCredits, type TransitCredits } from "@openwebmap/shared/transit-attribution";
import { describe, expect, it } from "vitest";
import type { MotisPlan } from "../src/motis.ts";
import { createApp } from "../src/server.ts";
import { FakeMotis, FakeValhalla } from "./fakes.ts";

describe("server", () => {
  const app = () =>
    createApp({
      motis: new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis(),
      valhalla: new FakeValhalla([]),
      maxPrePostS: 1800,
      maxDirectS: 7200,
      limits: { plans: new RateLimiter(2, 0.001), sharing: new RateLimiter(1, 0.001) },
    });
  const plan = (a: ReturnType<typeof createApp>, ip: string, extra = "") =>
    a.request(`/api/v6/plan?fromPlace=52.1,13.1&toPlace=52.2,13.2${extra}`, {
      headers: { "x-client-ip": ip },
    });

  it("limits plans per client, and plans with shared vehicles more", async () => {
    const a = app();
    expect((await plan(a, "1.1.1.1", "&preTransitModes=WALK,RENTAL")).status).toBe(200);
    expect((await plan(a, "1.1.1.1", "&directModes=RENTAL")).status).toBe(429);
    expect((await plan(a, "1.1.1.1")).status).toBe(429);
    expect((await plan(a, "2.2.2.2")).status).toBe(200);
  });

  it("names the publishers with a plan", async () => {
    const answer = await (await plan(app(), "1.1.1.1")).json();
    const { credits } = answer as { credits: TransitCredits };
    // all of the timetables' publishers, however many there are
    expect(credits.page).toBe("/api/transit/v1/credits");
    expect(parseTransitCredits(credits)).toEqual(credits);
  });

  it("names trains by their number on departure boards", async () => {
    const train = { mode: "HIGHSPEED_RAIL", displayName: "601A", tripShortName: "6607" };
    const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis();
    motis.stopTimes = async () => ({ stopTimes: [{ ...train, place: {} }] }) as never;
    const a = createApp({
      motis,
      valhalla: new FakeValhalla([]),
      maxPrePostS: 1800,
      maxDirectS: 7200,
      limits: { plans: new RateLimiter(2, 0.001), sharing: new RateLimiter(1, 0.001) },
    });
    const board = await (await a.request("/api/v6/stoptimes?stopId=x")).json();
    expect(board).toMatchObject({ stopTimes: [{ displayName: "TGV 6607" }] });
  });

  it("answers 400 for places that aren't coordinates, and only GET plans", async () => {
    const a = app();
    expect((await a.request("/api/v6/plan?fromPlace=x&toPlace=52.2,13.2")).status).toBe(400);
    expect(
      (await a.request("/api/v6/plan?fromPlace=52.1,13.1&toPlace=52.2,13.2", { method: "POST" }))
        .status,
    ).toBe(404);
  });

  describe("with stops on the way", () => {
    /** Walks only: everything is 1 km from everything. `waits`: a plan asks Valhalla until then. */
    const chain = (o: { tokens?: number; maxPlans?: number; maxQueued?: number } = {}) => {
      const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] }));
      const valhalla = new FakeValhalla([]);
      const a = createApp({
        motis: motis.asMotis(),
        valhalla,
        maxPrePostS: 1800,
        maxDirectS: 7200,
        maxPlans: o.maxPlans ?? 4,
        maxQueued: o.maxQueued ?? 4,
        limits: { plans: new RateLimiter(o.tokens ?? 30, 0.001), sharing: new RateLimiter(1, 0) },
      });
      return { a, motis, valhalla };
    };
    const TRIP = "/api/v6/plan?fromPlace=52.1,13.1&toPlace=52.1,13.1&stops=52.105,13.1";

    it("answers whole trips with their sections", async () => {
      const res = await chain().a.request(`${TRIP}&stay=1-60&time=2026-12-28T09:00:00Z`);
      expect(res.status).toBe(200);
      const { itineraries } = (await res.json()) as MotisPlan;
      expect(itineraries).toHaveLength(1);
      expect(itineraries[0]?.sections).toMatchObject([{ legs: 1 }, { legs: 1 }]);
    });

    it("counts as a plan per section, and never as one with shared vehicles", async () => {
      const { a } = chain({ tokens: 5 });
      const ask = () => a.request(`${TRIP}&preTransitModes=WALK,RENTAL`);
      expect((await ask()).status).toBe(200);
      expect((await ask()).status).toBe(200);
      expect((await ask()).status).toBe(429);
    });

    it("says it when there are too many stops", async () => {
      const { a, motis } = chain();
      const stops = Array.from({ length: 5 }, () => "52.105,13.1").join(";");
      expect((await a.request(TRIP.replace("52.105,13.1", stops))).status).toBe(422);
      expect((await a.request(`${TRIP}&stay=1-x`)).status).toBe(400);
      expect(motis.lastPlan).toBeUndefined();
    });

    it("takes one place in the line at a time, and leaves it when the client is gone", async () => {
      const { a, valhalla } = chain({ maxPlans: 1, maxQueued: 1 });
      let running = 0;
      let most = 0;
      let open = () => {};
      const gate = new Promise<void>((resolve) => (open = resolve));
      let reached = () => {};
      const working = new Promise<void>((resolve) => (reached = resolve));
      const { route } = valhalla;
      valhalla.route = async (...args) => {
        most = Math.max(most, ++running);
        reached();
        await gate;
        running--;
        return route.apply(valhalla, args);
      };
      const client = new AbortController();
      const gone = a.request(TRIP, { signal: client.signal });
      await working;
      const other = a.request("/api/v6/plan?fromPlace=52.1,13.1&toPlace=52.105,13.1");
      client.abort();
      open();
      expect((await gone).status).toBe(499);
      expect((await other).status).toBe(200);
      // of the chain's two plans only the first was begun
      expect(most).toBe(1);
      expect(valhalla.calls.filter((c) => c === "route pedestrian")).toHaveLength(2);
    });
  });
});
