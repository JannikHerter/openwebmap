import { TRANSIT_CREDITS } from "@openwebmap/shared/transit-attribution";
import { describe, expect, it } from "vitest";
import { Motis } from "../src/motis.ts";
import { createApp } from "../src/server.ts";
import { FakeValhalla } from "./fakes.ts";

// DELFI, Berlin Hbf on 15 Dec 2026. MOTIS reports both the operator's and VBB's trips.
const wismar = {
  mode: "REGIONAL_RAIL",
  routeShortName: "RE8",
  tripShortName: "062013",
  tripId: "20261215_08:41_de_3522421022",
  headsign: "Wismar Bahnhof",
  tripFrom: { stopId: "de_de:12062:900415502:1:50" },
  tripTo: { stopId: "de_de:13074:1011:3:1" },
  realTime: false,
  place: {
    stopId: "de_de:11000:900003200:4:57",
    parentId: "de_de:11000:900003201",
    scheduledTrack: "8",
    track: "8",
    scheduledDeparture: "2026-12-15T09:25:00Z",
    departure: "2026-12-15T09:25:00Z",
    scheduledArrival: "2026-12-15T09:14:00Z",
  },
};
const vbb = {
  ...wismar,
  tripId: "20261215_08:41_de_3519398259",
  headsign: "Wismar",
  tripFrom: { stopId: "de_de:12062:900415502:2:51" },
  tripTo: { stopId: "de_de:13074:1011:2:2_G" },
};
const path = "/api/v6/stoptimes?center=52.524945,13.369661&radius=150&n=12&language=de";

async function board(...stopTimes: unknown[]) {
  const motis = new Motis("http://motis", async (url) => {
    expect(url).toBe(`http://motis${path}`);
    return Response.json({ stopTimes, nextPageCursor: "more" });
  });
  const app = createApp({
    motis,
    valhalla: new FakeValhalla([]),
    maxPrePostS: 1800,
    maxDirectS: 7200,
  });
  const res = await app.request(path);
  expect(res.status).toBe(200);
  const result = (await res.json()) as {
    nextPageCursor: string;
    stopTimes: unknown[];
    credits: unknown;
  };
  expect(result.nextPageCursor).toBe("more");
  expect(result.credits).toEqual(TRANSIT_CREDITS);
  return result.stopTimes;
}

describe("station departures", () => {
  it("shows a train once even when the headsign and the end platforms differ", async () => {
    const baruth = {
      ...wismar,
      tripId: "20261215_06:21_de_3522420611",
      tripShortName: "062008",
      headsign: "Baruth, Bahnhof",
      tripFrom: wismar.tripTo,
      tripTo: { stopId: "de_de:12072:900245035:1:50" },
      place: {
        ...wismar.place,
        stopId: "de_de:11000:900003200:1:51",
        track: "2",
        scheduledTrack: "2",
        scheduledArrival: "2026-12-15T08:34:00Z",
        scheduledDeparture: "2026-12-15T08:43:00Z",
        departure: "2026-12-15T08:43:00Z",
      },
    };
    const other = {
      ...baruth,
      tripId: "20261215_06:21_de_3519397902",
      tripFrom: vbb.tripTo,
      headsign: "Baruth (Mark)",
    };
    expect(await board(baruth, other, wismar, vbb)).toEqual([baruth, wismar]);
  });

  it("keeps live rows in expected-time order and cancellations in either order", async () => {
    const later = {
      ...vbb,
      realTime: true,
      place: {
        ...vbb.place,
        departure: "2026-12-15T09:32:00Z",
        track: "5",
        stopId: "de_de:11000:900003200:3:54",
      },
    };
    const other = { ...wismar, tripShortName: "062015" };
    expect(await board(wismar, other, later)).toEqual([other, later]);
    const cancelled = { ...vbb, tripCancelled: true };
    expect(await board(cancelled, wismar)).toEqual([cancelled]);
    expect(await board(wismar, cancelled)).toEqual([cancelled]);
    expect(await board(cancelled, later)).toEqual([cancelled, later]);
    const alert = { ...vbb, alerts: [{ headerText: "Bauarbeiten" }] };
    expect(await board(wismar, alert)).toEqual([alert]);
  });

  it("leaves distinct trains, incomplete identities and other modes alone", async () => {
    const rows = [
      wismar,
      { ...vbb, tripShortName: "062015" },
      { ...vbb, tripTo: { stopId: "de_de:13074:1012:2:2" } },
      { ...vbb, place: { ...vbb.place, scheduledTrack: "9" } },
      { ...vbb, place: { ...vbb.place, scheduledDeparture: "2026-12-15T11:25:00Z" } },
      { ...vbb, tripShortName: "" },
      { ...wismar, tripShortName: "" },
      { ...vbb, tripFrom: undefined },
      { ...wismar, tripFrom: undefined },
      { ...wismar, mode: "BUS" },
      { ...vbb, mode: "BUS" },
    ];
    expect(await board(...rows)).toEqual(rows);
  });
});
