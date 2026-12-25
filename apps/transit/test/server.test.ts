import { RateLimiter } from "@openwebmap/shared/limits";
import { parseTransitCredits, type TransitCredits } from "@openwebmap/shared/transit-attribution";
import { describe, expect, it } from "vitest";
import { createApp, defaultLimits, MAX_PLANS } from "../src/server.ts";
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

  it("leaves others a slot when one client asks for all the plans with shared vehicles it may", () => {
    const { sharing } = defaultLimits();
    const at = (s: number) => sharing.take("1.1.1.1", s * 1000);
    const atOnce = Array.from({ length: 30 }, () => at(0)).filter(Boolean).length;
    expect(atOnce).toBe(15);
    expect(atOnce).toBeLessThan(MAX_PLANS);
    // then one every 5 s
    expect([at(4), at(5), at(6), at(10)]).toEqual([false, true, false, true]);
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
});
