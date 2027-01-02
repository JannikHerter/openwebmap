import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JsonArrayItems, Motis, ReachedPlaces } from "../src/motis.ts";

/** A one-to-all answer as MOTIS gives it (names with what a naive reader would trip on). */
const ANSWER = JSON.stringify({
  one: { name: "", lat: 50.1, lon: 8.6, level: 0, vertexType: "NORMAL" },
  all: [
    {
      place: {
        name: 'Burgstraße "{[x]}"',
        stopId: "a",
        lat: 50.12,
        lon: 8.7,
        vertexType: "TRANSIT",
      },
      duration: 23,
      k: 2,
    },
    { place: { name: "Back\\slash é", stopId: "b", lat: 50.2, lon: 8.8 }, duration: 41, k: 3 },
    { place: { name: "no stop", lat: 50.3, lon: 8.9 }, duration: 50, k: 1 },
  ],
});

describe("one-to-all", () => {
  it("only identifies a shared timetable for the known schedule-only server", async () => {
    const version = (motisVersion: string, hasStreetRouting: boolean) =>
      new Motis("http://motis", async () =>
        Response.json({ serverConfig: { motisVersion, hasStreetRouting } }),
      );
    const file = import.meta.filename;
    const motis = version("v2.11.4", false);
    expect(await motis.oneToAllTimetable(file)).toBeTruthy();
    expect(await motis.oneToAllTimetable(`${file}.missing`)).toBeUndefined();
    expect(await version("v2.11.5", false).oneToAllTimetable(file)).toBeUndefined();
    expect(await version("v2.11.4", true).oneToAllTimetable(file)).toBeUndefined();
  });

  it("reads the array's elements whatever the pieces the answer arrives in", () => {
    const whole: unknown[] = [];
    new JsonArrayItems((v) => whole.push(v)).push(ANSWER);
    expect(whole).toEqual(JSON.parse(ANSWER).all);
    for (let cut = 1; cut < ANSWER.length; cut++) {
      const got: unknown[] = [];
      const items = new JsonArrayItems((v) => got.push(v));
      items.push(ANSWER.slice(0, cut));
      items.push(ANSWER.slice(cut));
      expect(got).toEqual(whole);
    }
  });

  it("reads only places and minutes, whatever the pieces and the names", () => {
    const tricky = ANSWER.replace("no stop", '\\"lat\\":1,\\"lon\\":2,\\"duration\\":3,');
    const want = JSON.parse(tricky).all.map(
      (a: { place: { lat: number; lon: number }; duration: number }) => [
        ...[a.place.lat, a.place.lon, a.duration],
      ],
    );
    for (let cut = 1; cut < tricky.length; cut++) {
      const got: number[][] = [];
      const places = new ReachedPlaces((...place) => got.push(place));
      places.push(tricky.slice(0, cut));
      expect(places.complete).toBe(false);
      places.push(tricky.slice(cut));
      expect(got).toEqual(want);
      expect(places.complete).toBe(true);
    }
    const none = new ReachedPlaces(() => expect.unreachable());
    none.push('{"one":{"lat":50.1,"lon":8.6,"level":0},"all":[]}');
    expect(none.complete).toBe(true);
  });

  describe("from a server that ends its answer by closing the connection", () => {
    const server = createServer(async (req, res) => {
      if (req.url === "/api/v6/plan?numItineraries=5") {
        // the offsets it got, as the trips
        let body = "";
        for await (const c of req) body += c;
        res.writeHead(200, { connection: "close" });
        res.write('{"itineraries":');
        return res.end(`[${body}]}`);
      }
      if (!req.url?.startsWith("/api/v1/one-to-all")) {
        res.statusCode = 400;
        res.end("bad");
        return;
      }
      // no Content-Length, in small pieces, ended by closing (as MOTIS)
      res.writeHead(200, { "content-type": "application/json", connection: "close" });
      if (req.url.includes("one=truncated")) return res.end(ANSWER.slice(0, -2));
      let i = 0;
      const next = () => {
        if (i >= ANSWER.length) return res.end();
        res.write(ANSWER.slice(i, i + 7));
        i += 7;
        setImmediate(next);
      };
      next();
    });
    let base = "";
    beforeAll(async () => {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => server.close());

    it("keeps the stops with what hikes need of them", async () => {
      const stops = await new Motis(base).oneToAll("x", new Date(0), 120);
      expect(stops).toEqual([
        { stop: { stopId: "a", name: 'Burgstraße "{[x]}"', lat: 50.12, lon: 8.7 }, minutes: 23 },
        { stop: { stopId: "b", name: "Back\\slash é", lat: 50.2, lon: 8.8 }, minutes: 41 },
      ]);
    });

    it("posts a plan's offsets, and passes on an error", async () => {
      const motis = new Motis(base);
      const to = [{ stopId: "b", duration: 60, mode: "WALK" as const }];
      const plan = await motis.plan(new URLSearchParams({ numItineraries: "5" }), [], to);
      expect(plan).toEqual({ itineraries: [{ fromOffsets: [], toOffsets: to }] });
      await expect(motis.plan(new URLSearchParams(), [], [])).rejects.toMatchObject({
        status: 400,
        body: "bad",
      });
    });

    it("rejects a partial list even if it already contains whole stops", async () => {
      await expect(new Motis(base).oneToAll("truncated", new Date(0), 120)).rejects.toThrow(
        "incomplete one-to-all",
      );
    });
  });
});
