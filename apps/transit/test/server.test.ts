import { RateLimiter } from "@openwebmap/shared/limits";
import { parseTransitCredits, type TransitCredits } from "@openwebmap/shared/transit-attribution";
import { describe, expect, it } from "vitest";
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

  it("follows a trip that comes in a body, and only that way", async () => {
    const server = app();
    const headers = { "x-client-ip": "3.3.3.3" };
    const post = (body: string) =>
      server.request("/api/v6/follow", { method: "POST", headers, body });
    expect((await post("{}")).status).toBe(400);
    expect((await post(" ".repeat(30_000))).status).toBe(400);
    expect((await server.request("/api/v6/follow?query=x", { headers })).status).toBe(404);
    // (with shared vehicles: one, as for any plan)
    const query = "fromPlace=48.1,11.1&toPlace=48.2,11.2&postTransitModes=WALK,RENTAL";
    const time = "2026-12-28T08:00:00Z";
    const ride = { tripId: "1", fromStopId: "a", departure: time, toStopId: "b", arrival: time };
    const body = JSON.stringify({ query, rides: [{ ...ride, walk: 0 }], start: time });
    const other = { method: "POST", headers: { "x-client-ip": "4.4.4.4" }, body };
    const statuses = [];
    for (const _ of [1, 2]) statuses.push((await server.request("/api/v6/follow", other)).status);
    expect([statuses[0] === 429, statuses[1]]).toEqual([false, 429]);
  });

  it("says a plan's chances after it, by its id", async () => {
    const stop = (stopId: string, lat: number, lon: number) => ({
      stopId,
      name: stopId,
      lat,
      lon,
      modes: ["BUS"],
    });
    const [a, b] = [stop("a", 48.101, 11.1), stop("b", 48.199, 11.2)];
    const [startTime, endTime] = ["2026-12-28T08:00:00Z", "2026-12-28T09:00:00Z"];
    const times = { startTime, endTime, scheduledStartTime: startTime, scheduledEndTime: endTime };
    const legGeometry = { points: "", precision: 7, length: 0 };
    const ride = { mode: "BUS", tripId: "t", from: a, to: b, duration: 3600, ...times };
    const legs = [{ ...ride, realTime: false, legGeometry }];
    const itineraries = [{ duration: 3600, startTime, endTime, transfers: 0, legs }];
    const motis = new FakeMotis([a, b], () => ({ direct: [], itineraries })).asMotis();
    const asked: unknown[] = [];
    motis.strategy = async (_query, question, from, to) => {
      asked.push(question.trips, from[0]?.stopId, to[0]?.stopId);
      return [{ arrivals: [{ time: endTime, chance: 1 }], never: 0, guessed: true }];
    };
    const server = createApp({
      motis,
      valhalla: new FakeValhalla([a, b]),
      maxPrePostS: 1800,
      maxDirectS: 7200,
      limits: { plans: new RateLimiter(5, 0.001), sharing: new RateLimiter(1, 0.001) },
    });
    const headers = { "x-client-ip": "1.1.1.1" };
    const url = "/api/v6/plan?fromPlace=48.1,11.1&toPlace=48.2,11.2";
    const find = async (more = "") => {
      const answer = await server.request(`${url}${more}`, { headers });
      return (await answer.json()) as { chancesId?: string };
    };
    const without = await find();
    expect(without.chancesId).toBeUndefined();
    const found = await find("&chances=true");
    expect(asked).toEqual([]);
    const chances = (id = "") => server.request(`/api/v6/chances?id=${id}`, { headers });
    // (asked twice, searched once)
    for (const answer of await Promise.all([chances(found.chancesId), chances(found.chancesId)]))
      expect(await answer.json()).toEqual({
        trips: [{ chances: { likely: endTime, sure: endTime, guessed: true } }],
      });
    const trip = { tripId: "t", fromStopId: "a", departure: startTime };
    expect(asked).toEqual([
      [{ rides: [{ ...trip, toStopId: "b", arrival: endTime }], egress: 0 }],
      "a",
      "b",
    ]);
    expect((await chances("another")).status).toBe(404);
    // they count as plans
    expect((await chances(found.chancesId)).status).toBe(429);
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
