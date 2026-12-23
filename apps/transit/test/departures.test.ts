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

  // Basel SBB on 29 Dec 2026: the Swiss file has the ICE to the border, DELFI has it to Hamburg
  const swiss = {
    mode: "LONG_DISTANCE",
    routeShortName: "ICE",
    tripShortName: "76",
    tripId: "20261229_03:46_ch_1.TA",
    headsign: "Basel Bad Bf",
    tripTo: { stopId: "ch_8500090", lat: 47.567, lon: 7.607 },
    realTime: false,
    place: {
      stopId: "ch_8500010:0:7",
      lat: 47.5474,
      lon: 7.5896,
      track: "7",
      scheduledTrack: "7",
      scheduledDeparture: "2026-12-29T03:46:00Z",
    },
  };
  const delfi = {
    ...swiss,
    mode: "HIGHSPEED_RAIL",
    routeShortName: "20",
    tripShortName: "000076",
    tripId: "20261229_03:46_de_1",
    headsign: "Hamburg Hbf",
    tripTo: { stopId: "de_de:02000:10950", lat: 53.553, lon: 10.006 },
    place: {
      stopId: "de_ch:23005:6",
      lat: 47.5478,
      lon: 7.5906,
      scheduledDeparture: "2026-12-29T03:47:00Z",
    },
  };

  it("shows a train that two countries' files have once: the one that goes further, with the platform", async () => {
    const once = { ...delfi, place: { ...delfi.place, track: "7", scheduledTrack: "7" } };
    expect(await board(swiss, delfi)).toEqual([once]);
    expect(await board(delfi, swiss)).toEqual([once]);
  });

  it("takes the board's main file when both go to the same place", async () => {
    // Saarbrücken: SNCF calls the ICE "651B", DELFI "82"
    const paris = { lat: 48.8767, lon: 2.3584 };
    const de = { ...delfi, tripShortName: "009558", tripTo: { stopId: "de_x", ...paris } };
    const fr = {
      ...de,
      routeShortName: "651B",
      tripShortName: "9558",
      tripTo: { stopId: "fr-sncf_x", lat: 48.8771, lon: 2.3591 },
      place: { ...de.place, stopId: "fr-sncf_1" },
    };
    const other = { ...de, tripShortName: "009560" };
    expect(await board(fr, de, other)).toEqual([de, other]);
  });

  it("keeps a delay of the listing that ends at the border, with the train's destination", async () => {
    const late = {
      ...swiss,
      realTime: true,
      place: { ...swiss.place, departure: "2026-12-29T03:56:00Z", track: "9" },
    };
    const once = { ...late, headsign: delfi.headsign, tripTo: delfi.tripTo };
    expect(await board(late, delfi)).toEqual([once]);
    expect(await board(delfi, late)).toEqual([once]);
    // two reports: nobody knows which one is right
    const other = { ...delfi, realTime: true };
    expect(await board(late, other)).toEqual([late, other]);
  });

  it("moves an alert to the listing that goes further", async () => {
    const alerts = [{ headerText: "Bauarbeiten" }];
    const here = [{ headerText: "Lift" }];
    const row = { ...swiss, alerts, place: { ...swiss.place, alerts: here } };
    const place = { ...delfi.place, track: "7", scheduledTrack: "7", alerts: here };
    expect(await board(row, delfi)).toEqual([{ ...delfi, alerts, place }]);
  });

  it("takes over a platform only where none is known", async () => {
    const own = { ...delfi, place: { ...delfi.place, track: "4", scheduledTrack: "4" } };
    expect(await board(swiss, own)).toEqual([own]);
    // the changed platform comes with the planned one
    const moved = { ...swiss, place: { ...swiss.place, track: "9" } };
    const [once] = (await board(moved, delfi)) as (typeof swiss)[];
    expect(once?.place).toMatchObject({ track: "9", scheduledTrack: "7" });
  });

  it("shows a train that three files have once", async () => {
    const third = { ...swiss, tripId: "x", place: { ...swiss.place, stopId: "lu_1" } };
    const rows = (await board(swiss, third, delfi)) as (typeof swiss)[];
    expect(rows.map((r) => r.tripId)).toEqual([delfi.tripId]);
  });

  it("leaves two files' trains alone that differ in number, time, class or station", async () => {
    const re = { ...delfi, mode: "REGIONAL_RAIL", tripShortName: "87403" };
    const s3 = { ...swiss, mode: "SUBURBAN", tripShortName: "3" };
    const pairs = [
      [swiss, { ...delfi, tripShortName: "000078" }],
      [swiss, { ...delfi, place: { ...delfi.place, scheduledDeparture: "2026-12-29T03:49:00Z" } }],
      [{ ...swiss, tripShortName: "87403" }, re],
      [swiss, { ...delfi, place: { ...delfi.place, lat: 47.56 } }],
      [swiss, { ...delfi, mode: "BUS" }],
      [s3, { ...s3, place: delfi.place }],
      // one file's two trains
      [delfi, { ...delfi, tripId: "y" }],
    ];
    for (const rows of pairs) expect(await board(...rows)).toEqual(rows);
  });

  it("merges nothing when one file has the number twice", async () => {
    const berlin = { ...delfi, tripId: "y", headsign: "Berlin Hbf" };
    for (const rows of [
      [delfi, berlin, swiss],
      [swiss, berlin, delfi],
    ])
      expect(await board(...rows)).toEqual(rows);
  });

  // Annemasse on 29 Dec 2026: the town's own file and the Swiss one
  const own = {
    mode: "BUS",
    routeShortName: "T1",
    routeColor: "e2001a",
    tripId: "20261229_05:00_fr-tac_1",
    headsign: "Altéa P+R",
    tripTo: { stopId: "fr-tac_9", lat: 46.2003, lon: 6.2891 },
    realTime: false,
    place: {
      stopId: "fr-tac_1",
      lat: 46.1995,
      lon: 6.2365,
      scheduledDeparture: "2026-12-29T04:00:00Z",
    },
  };
  const { routeColor: _, ...plain } = own;
  const copy = {
    ...plain,
    tripId: "20261229_05:00_ch_1",
    headsign: "Cranves-Sales, Altéa P+R",
    tripTo: { stopId: "ch_9", lat: 46.2018, lon: 6.2895 },
    place: { ...own.place, stopId: "ch_1", lat: 46.1999 },
  };
  const later = (row: typeof copy, minutes: number) => ({
    ...row,
    tripId: `${row.tripId}+${minutes}`,
    place: { ...row.place, scheduledDeparture: `2026-12-29T04:0${minutes}:00Z` },
  });

  it("shows a bus that two countries' files have once, with its colour", async () => {
    expect(await board(copy, own)).toEqual([own]);
    expect(await board(own, copy)).toEqual([own]);
    // "3" and "T3", and a delay stays
    const live = { ...copy, routeShortName: "1", realTime: true };
    expect(await board(own, live)).toEqual([live]);
  });

  it("pairs trams that follow each other one to one", async () => {
    const rows = [own, later(own, 1), copy, later(copy, 1)];
    expect(await board(...rows)).toEqual([own, later(own, 1)]);
    expect(await board(own, later(copy, 1), later(own, 1))).toEqual([own, later(own, 1)]);
  });

  it("leaves buses alone that differ in line, last stop, stop, time or mode, or are in one file", async () => {
    const pairs = [
      [own, { ...copy, routeShortName: "T2" }],
      [own, { ...copy, routeShortName: "T1B" }],
      [own, { ...copy, tripTo: { stopId: "ch_8", lat: 46.18, lon: 6.27 } }],
      [own, { ...copy, tripTo: undefined }],
      [own, { ...copy, place: { ...copy.place, lat: 46.2015 } }],
      [own, later(copy, 2)],
      [own, { ...copy, mode: "TRAM" }],
      [own, { ...own, tripId: "z" }],
      [
        { ...own, routeShortName: "" },
        { ...copy, routeShortName: "" },
      ],
    ];
    for (const rows of pairs) expect(await board(...rows)).toEqual(rows);
  });
});
