import { afterEach, describe, expect, it, vi } from "vitest";
import { type Departure, Motis, type MotisItinerary } from "../src/motis.ts";

const at = (stopId: string) => [{ stopId, duration: 0, mode: "WALK" as const }];
const departures: Departure[] = ["a", "b", "c"].map((stop, i) => ({
  time: `2026-12-28T0${i}:00:00.000Z`,
  maxTravelTime: 100 + i,
  fromOffsets: at(stop),
}));
const trip = (id: string, departure?: number): MotisItinerary => ({
  id,
  duration: 0,
  startTime: "",
  endTime: "",
  transfers: 0,
  legs: [],
  ...(departure === undefined ? {} : { departure }),
});

interface Asked {
  query: URLSearchParams;
  body: {
    fromOffsets: Array<{ stopId: string }>;
    departures?: Departure[];
    departuresTimeout?: number;
  };
}

function motis(answer: (asked: Asked) => unknown) {
  const asked: Asked[] = [];
  const m = new Motis("http://motis", (async (url: string, init: RequestInit) => {
    const one = { query: new URL(url).searchParams, body: JSON.parse(String(init.body)) };
    asked.push(one);
    const found = answer(one);
    return new Response(JSON.stringify(found), { status: found ? 200 : 500 });
  }) as typeof fetch);
  const ask = async (limitMs = 2500) => {
    const found = await m.departures(new URLSearchParams("x=1"), departures, at("z"), limitMs);
    return found.map((its) => its?.map((it) => it.id));
  };
  return { asked, ask };
}

describe("the chances of trips", () => {
  const ride = { tripId: "t", fromStopId: "a", departure: "d", toStopId: "z", arrival: "e" };
  const question = { now: "n", until: "u", trips: [{ rides: [ride], egress: 60 }] };
  const answered = (more: object) => {
    let body: unknown;
    const m = new Motis("http://motis", (async (_: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ itineraries: [trip("way")], ...more }));
    }) as typeof fetch);
    const query = new URLSearchParams();
    return m.strategy(query, question, at("a"), at("z")).then((found) => ({ found, body }));
  };

  it("are one question, with the delays", async () => {
    const trips = [{ arrivals: [{ time: "t", chance: 1 }], never: 0, guessed: false }];
    const { found, body } = await answered({ strategy: { trips } });
    expect(found).toEqual(trips);
    expect(body).toMatchObject({ fromOffsets: at("a"), toOffsets: at("z"), strategy: question });
    expect(body).toHaveProperty("strategy.delays.regions");
  });

  it("aren't known to every build, which then answers with ordinary trips", async () => {
    expect((await answered({})).found).toBeUndefined();
  });
});

describe("several departures to one destination", () => {
  afterEach(() => void vi.useRealTimers());

  it("are one request, and those there was no time for aren't known", async () => {
    // (the time MOTIS gets is what is left of the limit)
    vi.useFakeTimers({ toFake: ["Date"] });
    const { asked, ask } = motis(() => ({
      itineraries: [trip("b1", 1), trip("b2", 1)],
      debugOutput: { n_departures: 2 },
    }));
    expect(await ask()).toEqual([[], ["b1", "b2"], undefined]);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.body.departures).toEqual(departures);
    expect(asked[0]?.body.departuresTimeout).toBe(2200);
    // no time left for a search
    expect(await ask(300)).toEqual([undefined, undefined, undefined]);
    expect(asked).toHaveLength(1);
  });

  it("are searched one by one by a MOTIS that doesn't know them", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { asked, ask } = motis(({ query, body }) => {
      const stop = body.fromOffsets[0]?.stopId;
      return stop === "b"
        ? undefined
        : { itineraries: [trip(`${stop} ${query.get("time")} ${query.get("maxTravelTime")}`)] };
    });
    const found = [
      ["a 2026-12-28T00:00:00.000Z 100"],
      undefined,
      ["c 2026-12-28T02:00:00.000Z 102"],
    ];
    expect(await ask()).toEqual(found);
    // the first request was the first departure's own
    expect(asked).toHaveLength(3);
    expect(await ask()).toEqual(found);
    expect(asked.slice(3).map((a) => a.body.departures)).toEqual([undefined, undefined, undefined]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
