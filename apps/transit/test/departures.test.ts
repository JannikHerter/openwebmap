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

const board = (...stopTimes: unknown[]) => boardAt(path, stopTimes);
const arrivals = (...stopTimes: unknown[]) => boardAt(`${path}&arriveBy=true`, stopTimes);

async function boardAt(path: string, stopTimes: unknown[]) {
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
    // (the alert as the apps get it: notices.ts)
    expect(await board(wismar, alert)).toEqual([{ ...vbb, notices: [{ title: "Bauarbeiten" }] }]);
  });

  it("shows a train once when only one of the listings has the platform", async () => {
    // (Berlin Hbf on 26 Dec 2026: the operator's trips have only the station)
    const { scheduledTrack: _, track: __, parentId: ___, ...place } = wismar.place;
    const at = { ...place, stopId: "de_de:11000:900003200", lat: 52.525592, lon: 13.369545 };
    const operator = { ...wismar, place: at };
    const located = { ...vbb, place: { ...vbb.place, lat: 52.524959, lon: 13.368911 } };
    expect(await board(operator, located)).toEqual([located]);
    expect(await board(located, operator)).toEqual([located]);
    // Magdeburg Hbf's id in one of them
    const id = (stopId: string) => ({ ...located.tripTo, stopId });
    const [plain, twice] = [
      { ...operator, tripTo: id("de_de:15003:8010224") },
      { ...located, tripTo: id("de_de:15003:8010224_G_G") },
    ];
    expect(await board(plain, twice)).toEqual([twice]);
    // neither has it
    const unknown = { ...located, place: { ...at, stopId: "de_de:11000:900003200:1:50" } };
    expect(await board(operator, unknown)).toEqual([operator]);
    // another station, 5 km away
    const away = { ...operator, place: { ...at, lat: 52.48 } };
    expect(await board(away, located)).toEqual([away, located]);
    // at its first stop it has no arrival
    const starts = (row: typeof operator) => ({
      ...row,
      place: { ...row.place, scheduledArrival: undefined },
    });
    expect(await board(starts(operator), starts(located))).toHaveLength(1);
    // the one with a report stays, with the other's platform
    const late = { ...operator, realTime: true };
    expect(await board(late, located)).toEqual([
      { ...late, place: { ...late.place, scheduledTrack: "8", track: "8" } },
    ]);
    // two reports with two platforms: nobody knows which one a third is about
    const [five, six] = ["5", "6"].map((track) => ({
      ...located,
      realTime: true,
      place: { ...located.place, track },
    }));
    expect(await board(five, six, late)).toEqual([five, six, late]);
    // two stations 670 m apart, and a stop in between: nobody knows which of them it is
    const [south, between, north] = [52.522, 52.525, 52.528].map((lat, i) => ({
      ...located,
      place: { ...(i === 1 ? at : located.place), parentId: undefined, stopId: `de_${i}`, lat },
    }));
    expect(await board(between, south, north)).toEqual([between, south, north]);
    // nor does a report in between get a platform of one of them
    const report = { ...between, realTime: true };
    expect(await board(south, report, north)).toEqual([south, report, north]);
    // "3" is a line's number, not a train's: two may leave at once
    const line = [operator, located].map((row) => ({ ...row, tripShortName: "3" }));
    expect(await board(...line)).toEqual(line);
    // two platforms: two trains, and the one without a platform is one of them
    const nine = { ...located, place: { ...located.place, scheduledTrack: "9", track: "9" } };
    const eight = { ...located, tripId: "20261215_08:41_de_8" };
    for (const rows of [
      [eight, nine, operator],
      [eight, operator, nine],
      [operator, eight, nine],
    ]) {
      expect(await board(...rows)).toEqual([eight, nine]);
      // nobody knows which of them a report is about
      const live = rows.map((row) => (row === operator ? late : row));
      expect(await board(...live)).toEqual(live);
    }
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

  it("keeps the same passenger name and line filter when different files win at Salzburg", async () => {
    const here = {
      lat: 47.813,
      lon: 13.046,
      scheduledArrival: "2026-12-31T14:53:00Z",
      scheduledDeparture: "2026-12-31T15:00:00Z",
    };
    const oebb = {
      mode: "LONG_DISTANCE",
      realTime: false,
      tripId: "20261231_12:30_at-oebb_46",
      headsign: "München Hauptbahnhof",
      routeShortName: "",
      displayName: "EC 114",
      tripShortName: "EC 114",
      tripFrom: { name: "Jesenice", lat: 46.436, lon: 14.055 },
      tripTo: { name: "Freilassing Bahnhof", lat: 47.837, lon: 12.977 },
      place: { ...here, stopId: "at-oebb_at:45:50002:0:5" },
    };
    const out = {
      ...oebb,
      tripId: "20261231_16:00_de_3532965619",
      routeShortName: "62",
      displayName: "62",
      tripShortName: "000114",
      headsign: "München Hbf",
      tripFrom: { name: "Salzburg Hbf", lat: 47.813, lon: 13.046 },
      tripTo: { name: "München Hbf", lat: 48.14, lon: 11.557 },
      place: { ...here, stopId: "de_at:45:50002" },
    };
    const incoming = {
      ...out,
      tripId: "20261231_12:40_de_3532976492",
      tripFrom: { name: "Villach Hbf", lat: 46.619, lon: 13.849 },
      tripTo: out.tripFrom,
      headsign: "Salzburg Hbf",
    };
    // Both apps group "EC 114" under "EC" only if the trip number itself is numeric.
    expect(await arrivals(incoming, oebb)).toEqual([{ ...oebb, tripShortName: "114" }]);
    const once = { ...out, displayName: "EC 114", tripFrom: oebb.tripFrom };
    expect(await board(oebb, out)).toEqual([once]);
    expect(await board(out, oebb)).toEqual([once]);
    expect(await board(out)).toEqual([out]);
    // A numbered line and a class inferred from a line code don't supply the train's name.
    for (const line of ["IC 21", "190A"]) {
      const copy = { ...oebb, displayName: line, routeShortName: line, tripShortName: "114" };
      expect(await board(out, copy)).toEqual([{ ...out, tripFrom: oebb.tripFrom }]);
    }
    // The files disagree on the class: don't pick one by order.
    const other = {
      ...oebb,
      displayName: "IC 114",
      tripShortName: "114",
      place: { ...here, stopId: "si_1" },
    };
    expect(await board(out, oebb, other)).toEqual([{ ...out, tripFrom: oebb.tripFrom }]);
  });

  it("shows a train's number beside a bare class, without replacing an explicit name", async () => {
    const ec = {
      ...delfi,
      mode: "LONG_DISTANCE",
      displayName: "EC",
      routeShortName: "EC",
      tripShortName: "000115",
    };
    const ice = { ...delfi, displayName: "43", routeShortName: "43", tripShortName: "000104" };
    const line = { ...ec, displayName: "IC 21", routeShortName: "IC 21", tripShortName: "000663" };
    expect(await board(ec, ice, line)).toEqual([{ ...ec, displayName: "EC 115" }, ice, line]);
  });

  it("knows a train whose number is only its line's name", async () => {
    // Malmö: Sweden's file has the train to Hamburg as line "391" of "SJ", without a number
    const { tripShortName: _, ...train } = { ...delfi, place: { ...delfi.place, stopId: "se_1" } };
    const swedish = { ...train, agencyName: "SJ", routeShortName: "76", displayName: "76" };
    const line = { ...swedish, routeShortName: "391", displayName: "391" };
    const german = { ...delfi, tripShortName: "000391" };
    const rows = await board(line, german);
    expect(rows).toHaveLength(1);
    // however short the number is
    expect(await board(swedish, delfi)).toHaveLength(1);
  });

  it("knows a train by the class and number that its file has as the line's name", async () => {
    // Slovenia's file: line "EC 76", and the train itself has no number
    const { tripShortName: _, ...train } = { ...delfi, place: { ...delfi.place, stopId: "si_1" } };
    const named = (name: string) => ({ ...train, routeShortName: name, displayName: name });
    expect(await board(named("EC 76"), delfi)).toHaveLength(1);
    expect(await board(named("EC 77"), delfi)).toHaveLength(2);
    // "IC 1" may be a line of many trains
    expect(await board(named("IC 1"), { ...delfi, tripShortName: "1" })).toHaveLength(2);
    // its regional trains count too when the files' times differ: here it has most of the trains
    const at = (time: string) => `2026-12-29T${time}:00Z`;
    const ends = { tripFrom: { lat: 46.44, lon: 14.05 }, tripTo: delfi.tripTo };
    const own = { ...named("EC 76"), ...ends };
    const local = (n: number) => ({
      ...named(`LP ${n}`),
      mode: "REGIONAL_RAIL",
      tripId: `si_${n}`,
      place: { ...own.place, scheduledDeparture: at("05:00") },
    });
    const late = { ...delfi, ...ends, place: { ...delfi.place, scheduledDeparture: at("03:37") } };
    const kept = { place: { scheduledDeparture: at("03:47") } };
    const locals = [3164, 3165].map((n) => ({ tripId: `si_${n}` }));
    expect(await board(late, own, local(3164), local(3165))).toMatchObject([kept, ...locals]);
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

  it("names where a train goes that both files end at the border", async () => {
    // Wien on 26 Dec 2026: people stay seated at Břeclav, and only DELFI knows that it goes on to Berlin
    const end = { stopId: "at-oebb_1", name: "Břeclav", lat: 48.754, lon: 16.892 };
    const wien = { lat: 48.185, lon: 16.376, scheduledDeparture: "2026-12-26T12:10:00Z" };
    const oebb = {
      mode: "HIGHSPEED_RAIL",
      tripShortName: "RJ 250",
      tripId: "20261226_13:10_at-oebb_1",
      headsign: "Praha hl.n.",
      tripFrom: { stopId: "at-oebb_at:49:1349", name: "Wien Hbf", lat: 48.185, lon: 16.376 },
      tripTo: end,
      realTime: false,
      place: { ...wien, stopId: "at-oebb_at:49:1349" },
    };
    const german = {
      ...oebb,
      tripShortName: "000250",
      tripId: "20261226_13:10_de_1",
      headsign: "S+U Berlin Hauptbahnhof",
      tripTo: { ...end, stopId: "de_1", name: "Breclav" },
      place: { ...wien, stopId: "de_at:49:1349" },
    };
    // (Austria's file has most of the board's trains)
    const others = ["RJ 1", "RJ 2"].map((tripShortName) => ({ ...oebb, tripShortName }));
    const berlin = { ...oebb, headsign: german.headsign };
    expect(await board(...others, oebb, german)).toEqual([...others, berlin]);
    expect(await board(...others, german, oebb)).toEqual([...others, berlin]);
    // a delay stays
    const late = { ...oebb, realTime: true };
    expect(await board(...others, late, german)).toEqual([
      ...others,
      { ...late, headsign: german.headsign },
    ]);
    // DELFI has most of the trains here: the station is in Austria all the same
    const more = [1, 2, 3].map((n) => ({ ...german, tripShortName: `RJ ${n}` }));
    expect(await board(...more, german, oebb)).toEqual([...more, { ...german }]);
    expect(await board(...more, german, late)).toEqual([
      ...more,
      { ...late, headsign: "S+U Berlin Hauptbahnhof" },
    ]);
    // DELFI's says no more than the last stop, or no place
    for (const headsign of ["Breclav", "Břeclav", "via Brno", "250"])
      expect(await board(...others, oebb, { ...german, headsign })).toEqual([...others, oebb]);
    const via = { ...german, headsign: "Berlin (via Praha)" };
    expect(await board(...others, oebb, via)).toEqual([
      ...others,
      { ...oebb, headsign: via.headsign },
    ]);
    // it ends elsewhere, as far from here
    const west = { ...german, headsign: "Dresden", tripTo: { ...german.tripTo, lon: 15.86 } };
    expect(await board(...others, oebb, west)).toEqual([...others, oebb]);
    expect(await board(late, west)).toEqual([late]);
    expect(await board(west, late)).toEqual([late]);
    // one word in common isn't one place
    const [main, oder] = ["Frankfurt (Main) Hbf", "Frankfurt (Oder)"];
    expect(await board({ ...late, headsign: main }, { ...german, headsign: oder })).toEqual([
      { ...late, headsign: oder },
    ]);
    // nor is another spelling another place
    const polish = { ...late, headsign: "Przemysl Główny" };
    expect(await board(polish, { ...german, headsign: "Przemysl Glowny" })).toEqual([polish]);
    // two others that disagree
    const czech = {
      ...german,
      headsign: "Děčín",
      place: { ...wien, stopId: "cz-pid_1" },
    };
    expect(await board(...others, oebb, german, czech)).toEqual([...others, oebb]);
    const [viaBrno, viaPardubice] = [
      { ...german, headsign: "Berlin via Brno" },
      { ...czech, headsign: "Dresden via Pardubice" },
    ];
    expect(await board(...others, oebb, viaBrno, viaPardubice)).toEqual([...others, oebb]);
    // one word in common isn't one place, but the longer name of one is
    for (const [one, other, says] of [
      ["Frankfurt (Main) Hbf", "Frankfurt (Oder)", oebb.headsign],
      ["Berlin Hbf", "Berlin Gesundbrunnen", "Berlin Gesundbrunnen"],
      ["Berlin Hbf", "S+U Berlin Hauptbahnhof", "Berlin Hbf"],
    ] as const) {
      const two = [
        { ...german, headsign: one },
        { ...czech, headsign: other },
      ];
      const expected = [...others, { ...oebb, headsign: says }];
      expect(await board(...others, oebb, ...two)).toEqual(expected);
      expect(await board(...others, oebb, ...two.reverse())).toEqual(expected);
    }
    // it says the same all the way, also at a station in Germany (S6 5412 at Mittenwald, NJ 40490 at Passau)
    const stop = (row: typeof oebb, stopId: string) => ({
      ...row,
      place: { ...row.place, stopId },
    });
    const there = [stop(oebb, "at-oebb_de:09180:1"), stop(german, "de_de:09180:1")];
    expect((await board(...there)).map((row) => (row as typeof oebb).headsign)).toEqual([
      german.headsign,
    ]);
    // from a third country neither knows better
    const hungary = [oebb, german].map((row) => ({
      ...row,
      tripFrom: { ...row.tripFrom, stopId: "de_hu:1" },
    }));
    expect(await board(...hungary)).toEqual([hungary[0]]);
    // nor if no id says the country
    const unknown = [oebb, german].map((row) => ({
      ...row,
      tripFrom: { ...row.tripFrom, stopId: "1" },
    }));
    expect(await board(...unknown)).toEqual([unknown[0]]);
    // the country is the furthest start's: a nearer one's isn't taken instead, in whatever order the rows are
    const swiss = {
      ...oebb,
      tripId: "20261226_13:10_ch_1",
      headsign: "Břeclav",
      tripFrom: { stopId: "ch_8503000", name: "Zürich HB", lat: 47.378, lon: 8.54 },
      place: { ...wien, stopId: "ch_1" },
    };
    const passau = { stopId: "de_de:1", name: "Passau Hbf", lat: 48.574, lon: 13.451 };
    const [a, b, c] = [swiss, oebb, { ...german, realTime: true, tripFrom: passau }];
    const all = [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ];
    const signs = async (change: (row: typeof oebb) => object) => {
      const boards = await Promise.all(all.map((rows) => board(...rows.map(change))));
      // (one row each)
      return new Set(boards.map((b) => b.map((r) => (r as typeof oebb).headsign).join(" + ")));
    };
    // (nobody knows the country, and two name a place: the one with the report keeps its own)
    expect(await signs((row) => row)).toEqual(new Set([c.headsign]));
    // only the nearest start's country is known
    const near = (row: typeof oebb) =>
      row === oebb
        ? { ...row, realTime: true }
        : { ...row, realTime: false, tripFrom: { ...row.tripFrom, stopId: "1" } };
    expect(await signs(near)).toEqual(new Set([oebb.headsign]));
    // one start, which the files put in two countries
    const ids = new Map([swiss, oebb].map((row, i) => [row, ["ch_1", "at-oebb_at:1"][i]]));
    const tied = (row: typeof oebb) => ({
      ...row,
      tripFrom: { ...passau, stopId: ids.get(row) ?? passau.stopId },
    });
    expect(await signs(tied)).toEqual(new Set([c.headsign]));
  });

  it("moves an alert to the listing that goes further", async () => {
    const alerts = [{ headerText: "Bauarbeiten" }];
    const here = [{ headerText: "Lift" }];
    const row = { ...swiss, alerts, place: { ...swiss.place, alerts: here } };
    const place = { ...delfi.place, track: "7", scheduledTrack: "7" };
    const notices = [{ title: "Bauarbeiten" }, { title: "Lift" }];
    expect(await board(row, delfi)).toEqual([{ ...delfi, notices, place }]);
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

  it("keeps both when one file has the number twice, but not the other file's third", async () => {
    const berlin = { ...delfi, tripId: "y", headsign: "Berlin Hbf" };
    const on7 = (row: typeof delfi) => ({
      ...row,
      place: { ...row.place, track: "7", scheduledTrack: "7" },
    });
    expect(await board(delfi, berlin, swiss)).toEqual([on7(delfi), on7(berlin)]);
    expect(await board(swiss, berlin, delfi)).toEqual([on7(berlin), on7(delfi)]);
    // it says something of its own, or goes further
    const late = { ...swiss, realTime: true };
    expect(await board(delfi, berlin, late)).toEqual([delfi, berlin, late]);
    const milan = { ...swiss, tripTo: { stopId: "x", lat: 45.486, lon: 9.204 } };
    const short = [delfi, berlin].map((row) => ({ ...row, tripTo: swiss.tripTo }));
    expect(await board(...short, milan)).toEqual([...short, milan]);
  });

  it("leaves out a file's second listing of a train that has only a part of its way", async () => {
    // Břeclav on 13 Jan 2027: DELFI has rj 174 to Kiel as "RJ" (from Děčín on as another trip) and, from Kúty to Děčín, as "27"
    const decin = { stopId: "de_9", name: "Decin hl.n.", lat: 50.774, lon: 14.201 };
    const at = { lat: 48.7547, lon: 16.893, scheduledDeparture: "2027-01-13T10:12:00Z" };
    const rj = {
      mode: "HIGHSPEED_RAIL",
      routeShortName: "RJ",
      tripShortName: "000174",
      tripId: "20270113_07:12_de_1",
      headsign: "Kiel Hbf",
      tripFrom: { stopId: "de_1", name: "Sturovo", lat: 47.813, lon: 18.695 },
      tripTo: decin,
      realTime: false,
      place: { stopId: "de_5", ...at },
    };
    const part = {
      ...rj,
      routeShortName: "27",
      tripId: "20270113_09:55_de_2",
      headsign: "Decin hl.n.",
      tripFrom: { stopId: "de_2", name: "Kuty(Gr)", lat: 48.66, lon: 17.048 },
    };
    expect(await board(rj, part)).toEqual([rj]);
    expect(await board(part, rj)).toEqual([rj]);
    // so Slovakia's listing isn't a third one, but joined
    const slovak = {
      ...rj,
      mode: "LONG_DISTANCE",
      routeShortName: "rj 174",
      tripShortName: "174",
      tripId: "20270113_06:30_sk-zsr_1",
      tripFrom: { stopId: "sk-zsr_1", name: "Budapest-Nyugati pu", lat: 47.511, lon: 19.057 },
      tripTo: { stopId: "sk-zsr_9", name: "Kiel Hbf", lat: 54.315, lon: 10.132 },
      place: { stopId: "sk-zsr_5", ...at },
    };
    const { tripFrom } = slovak;
    // (DELFI's row stays: its trip goes on to Kiel with every stop)
    expect(await board(rj, slovak, part)).toEqual([{ ...rj, tripTo: slovak.tripTo, tripFrom }]);
    // unless the train ends in DELFI's file, and goes on in the other
    const ends = { ...rj, headsign: "Decin hl.n." };
    expect(await board(ends, slovak, part)).toEqual([slovak]);
    // or the other one has a report
    const late = { ...slovak, realTime: true };
    expect(await board(rj, late, part)).toEqual([late]);
    // where it arrives, the one that comes from further away stays: ŽSR's rj 175 from Hamburg, DELFI's only from Děčín
    const budapest = { headsign: "Budapest-Nyugati pu", tripTo: slovak.tripFrom };
    const back = { ...rj, ...budapest, tripFrom: decin };
    const backPart = { ...part, headsign: "Kuty(Gr)", tripFrom: decin, tripTo: part.tripFrom };
    const hamburg = { stopId: "sk-zsr_2", name: "Hamburg-Altona", lat: 53.552, lon: 9.935 };
    const fromHamburg = { ...slovak, ...budapest, tripFrom: hamburg };
    expect(await arrivals(back, fromHamburg, backPart)).toEqual([fromHamburg]);
    expect(await board(back, fromHamburg, backPart)).toEqual([{ ...back, tripFrom: hamburg }]);
    // the listings that go still count for which file has most of the board's trains
    const munich = {
      ...rj,
      routeShortName: "RJX",
      tripShortName: "62",
      headsign: "München Hbf",
      tripTo: { stopId: "de_m", name: "München Hbf", lat: 48.14, lon: 11.558 },
      place: { stopId: "de_5", ...at, scheduledDeparture: "2027-01-13T11:00:00Z" },
    };
    const itsTwin = {
      ...munich,
      tripId: "20270113_08:00_sk-zsr_2",
      place: { ...munich.place, stopId: "sk-zsr_5" },
    };
    const another = { ...slovak, tripShortName: "80", tripId: "20270113_08:00_sk-zsr_3" };
    const rows = await board(itsTwin, munich, another, rj, part);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ tripId: munich.tripId });
    // the same way twice: the one with a name stays
    const whole = { ...part, routeShortName: "RJ" };
    expect(await board(part, whole)).toEqual([whole]);
    expect(await board(whole, part)).toEqual([whole]);

    const zurich = { stopId: "de_z", name: "Zürich HB", lat: 47.378, lon: 8.54 };
    const later = { ...part.place, scheduledDeparture: "2027-01-13T10:13:00Z" };
    for (const other of [
      // named like the other: maybe two portions
      { ...part, routeShortName: "RJ" },
      // people stay seated in it to somewhere else
      { ...part, headsign: "Zürich HB" },
      // a portion for somewhere else, or from there
      { ...part, headsign: "Zürich HB", tripTo: zurich },
      { ...part, tripFrom: { stopId: "de_g", name: "Graz Hbf", lat: 47.073, lon: 15.417 } },
      // nobody knows where to
      { ...part, tripTo: undefined },
      // it says something of its own
      { ...part, realTime: true },
      { ...part, alerts: [{ headerText: "Bauarbeiten" }] },
      { ...part, tripShortName: "000176" },
      { ...part, place: later },
    ])
      expect(await board(rj, other)).toHaveLength(2);
  });

  it("keeps portions of a train, and what only one of its listings knows", async () => {
    const places = {
      amsterdam: ["Amsterdam Centraal", 52.379, 4.9],
      wien: ["Wien Hbf", 48.185, 16.377],
      innsbruck: ["Innsbruck Hbf", 47.263, 11.401],
      hamburg: ["Hamburg Hbf", 53.553, 10.007],
      basel: ["Basel SBB", 47.547, 7.589],
      zurich: ["Zürich HB", 47.378, 8.54],
      liestal: ["Liestal", 47.484, 7.731],
      muenchen: ["München Hbf", 48.14, 11.558],
      bremen: ["Bremen Hbf", 53.083, 8.814],
      frankfurt: ["Frankfurt (Main) Hauptbahnhof", 50.107, 8.663],
      passau: ["Passau Hbf", 48.574, 13.451],
      budapest: ["Budapest-Keleti", 47.5, 19.084],
      kuty: ["Kuty(Gr)", 48.66, 17.048],
      decin: ["Decin hl.n.", 50.774, 14.201],
      dresden: ["Dresden Hbf", 51.04, 13.732],
      lindau: ["Lindau, Reutin Bahnhof", 47.552, 9.702],
      margrethen: ["St. Margrethen SG", 47.453, 9.638],
      reutin: [47.552, 9.703],
      koeln: [50.943, 6.959],
      hannover: [52.377, 9.741],
      wuerzburg: [49.802, 9.936],
      linz: [48.29, 14.292],
      breclav: [48.7547, 16.893],
    } as const;
    type End = Exclude<
      keyof typeof places,
      "koeln" | "hannover" | "wuerzburg" | "linz" | "breclav" | "reutin"
    >;
    type Here = Exclude<keyof typeof places, End>;
    let n = 0;
    const train = (line: string, no: string, from: End, here: Here, to: End, feed = "de") => {
      const end = (e: End) => {
        const [name, lat, lon] = places[e];
        return { stopId: `${feed}_${e}`, name, lat, lon };
      };
      const [lat, lon] = places[here];
      const t = "2027-01-13T10:12:00Z";
      return {
        mode: "HIGHSPEED_RAIL",
        routeShortName: line,
        tripShortName: no,
        tripId: `20270113_07:12_${feed}_${++n}`,
        headsign: places[to][0] as string,
        tripFrom: end(from),
        tripTo: end(to),
        realTime: false,
        place: { stopId: `${feed}_5`, lat, lon, scheduledDeparture: t, scheduledArrival: t },
      };
    };
    for (const [a, b] of [
      // a night train that splits on the way, and comes together there
      [
        train("NJ", "429", "amsterdam", "koeln", "wien"),
        train("91N", "429", "amsterdam", "koeln", "innsbruck"),
      ],
      [
        train("NJ", "428", "wien", "koeln", "amsterdam"),
        train("91N", "428", "innsbruck", "koeln", "amsterdam"),
      ],
      [
        train("ICE", "588", "muenchen", "wuerzburg", "hamburg"),
        train("25", "588", "muenchen", "wuerzburg", "bremen"),
      ],
      // the one by number goes further, or comes from further away
      [
        train("ICE", "71", "hamburg", "hannover", "basel"),
        train("20", "71", "hamburg", "hannover", "zurich"),
      ],
      [
        train("ICE", "73", "hamburg", "hannover", "basel"),
        train("20", "73", "hamburg", "hannover", "liestal"),
      ],
      [
        train("ICE", "72", "basel", "hannover", "hamburg"),
        train("20", "72", "zurich", "hannover", "hamburg"),
      ],
      // both by number, or in two files
      [
        train("27", "174", "kuty", "breclav", "decin"),
        train("28", "174", "kuty", "breclav", "decin"),
      ],
    ]) {
      expect(await board(a, b)).toHaveLength(2);
      expect(await arrivals(a, b)).toHaveLength(2);
    }

    // arrivals: the one from Frankfurt stays, though another file's goes further from here
    const ice = train("ICE", "21", "frankfurt", "linz", "wien");
    const copy = train("91", "21", "passau", "linz", "wien");
    const further = train("EC", "21", "passau", "linz", "budapest", "at-oebb");
    expect(await arrivals(ice, copy, further)).toMatchObject([{ tripId: ice.tripId }]);

    // DELFI's trip goes on to Kiel: a file that ends in Dresden doesn't say where the train goes
    const kiel = {
      ...train("RJ", "174", "budapest", "breclav", "decin"),
      headsign: "Kiel Hbf",
    };
    const part = train("27", "174", "kuty", "breclav", "decin");
    const short = train("rj", "174", "budapest", "breclav", "dresden", "sk-zsr");
    expect(await board(kiel, part, short)).toEqual([kiel]);
    // but it does if DELFI only says "Hauptbahnhof"
    const vague = { ...kiel, headsign: "Hauptbahnhof" };
    expect(await board(vague, part, short)).toMatchObject([
      { tripId: kiel.tripId, headsign: "Dresden Hbf" },
    ]);
    // "Decin" is no other place than "Decin hl.n.": the train ends there, the other file's goes on
    const ends = { ...kiel, headsign: "Decin" };
    expect(await board(ends, part, short)).toMatchObject([{ tripId: short.tripId }]);

    // (Ulm has three letters, and Amsterdam's "Centraal" is Arnhem's too)
    const ulm = { ...kiel, headsign: "Ulm Hbf" };
    expect(await board(ulm, part, short)).toMatchObject([{ headsign: "Ulm Hbf" }]);
    const centraal = {
      ...kiel,
      headsign: "Amsterdam Centraal",
      tripTo: { ...kiel.tripTo, name: "Arnhem Centraal" },
    };
    expect(await board(centraal, part, short)).toMatchObject([{ headsign: "Amsterdam Centraal" }]);
    // "Koebenhavn H" is København H: the other file's name of it is the better one
    const danish = { ...short, headsign: "København H" };
    expect(await board({ ...kiel, headsign: "Koebenhavn H" }, part, danish)).toMatchObject([
      { tripId: kiel.tripId, headsign: "København H" },
    ]);
    // a line's number with a letter, and a border station a little beside the way: Lindau – St. Margrethen (– Zürich)
    const ec = train("EC", "98", "lindau", "reutin", "zurich");
    expect(await board(ec, train("88", "98", "lindau", "reutin", "margrethen"))).toEqual([ec]);
    expect(await board(ec, train("12N", "98", "lindau", "reutin", "margrethen"))).toEqual([ec]);

    // the platform that only the copy has
    const track = { ...part, place: { ...part.place, scheduledTrack: "3" } };
    expect(await board(kiel, track)).toMatchObject([
      { tripId: kiel.tripId, place: { scheduledTrack: "3" } },
    ]);
    // DELFI's report stays where another file's listing comes from further away
    const late = { ...train("RJ", "175", "decin", "breclav", "budapest"), realTime: true };
    const latePart = train("27", "175", "decin", "breclav", "kuty");
    const far = train("rj", "175", "hamburg", "breclav", "budapest", "sk-zsr");
    expect(await arrivals(late, latePart, far)).toMatchObject([{ tripId: late.tripId }]);
    // a copy that doesn't say where to, or at another station of the city
    for (const other of [
      { ...part, headsign: undefined, tripTo: { ...part.tripTo, name: undefined } },
      { ...part, place: { ...part.place, lat: 48.77 } },
      // with another time of departure or arrival
      { ...part, place: { ...part.place, scheduledDeparture: "2027-01-13T10:14:00Z" } },
      { ...part, place: { ...part.place, scheduledArrival: "2027-01-13T10:10:00Z" } },
    ])
      expect(await board(kiel, other)).toHaveLength(2);
    // one only arrives and the other only leaves: no time to compare
    const from = { ...kiel, place: { ...kiel.place, scheduledArrival: undefined } };
    const to = { ...part, place: { ...part.place, scheduledDeparture: undefined } };
    expect(await board(from, to)).toHaveLength(2);
    // another country's file with a number for a line has no copy: the two are joined as ever (the first one of a tie)
    const foreign = train("27", "174", "budapest", "breclav", "decin", "sk-zsr");
    const named = train("RJ", "174", "budapest", "breclav", "decin");
    expect(await board(foreign, named)).toMatchObject([{ tripId: foreign.tripId }]);
  });

  it("shows a train that ends here once on a board of arrivals, from where it really starts", async () => {
    // Luxembourg on 28 Dec 2026: SNCF has the train from Metz, the Luxembourg file from the border
    const here = { lat: 49.6, lon: 6.134 };
    const sncf = {
      mode: "REGIONAL_RAIL",
      routeShortName: "C50+",
      tripShortName: "88744",
      tripId: "20261228_16:15_fr-sncf_1",
      headsign: "Luxembourg",
      tripFrom: { stopId: "fr-sncf_0", lat: 49.1098, lon: 6.1772 },
      tripTo: { stopId: "fr-sncf_9", ...here },
      realTime: false,
      place: { stopId: "fr-sncf_9", ...here, scheduledArrival: "2026-12-28T16:03:00Z" },
    };
    const lu = {
      ...sncf,
      routeShortName: "TER",
      tripId: "20261228_16:40_lu_1",
      tripFrom: { stopId: "lu_0", lat: 49.3536, lon: 6.1686 },
      tripTo: { stopId: "lu_9", ...here },
      place: { ...sncf.place, stopId: "lu_9" },
    };
    const next = { ...lu, tripShortName: "88746", tripId: "x" };
    const once = { ...lu, tripFrom: sncf.tripFrom };
    expect(await board(sncf, lu, next)).toEqual([once, next]);
    expect(await board(lu, sncf, next)).toEqual([once, next]);
    const later = { ...sncf.place, scheduledArrival: "2026-12-28T16:33:00Z" };
    expect(await board({ ...sncf, place: later }, lu)).toHaveLength(2);
    // it goes on in one of the files
    const on = { ...lu, place: { ...lu.place, scheduledDeparture: "2026-12-28T16:10:00Z" } };
    expect(await board(sncf, on)).toHaveLength(1);
    // one file has the number twice: each keeps its own start, unless the train comes from further
    const border = { ...lu, tripId: "y", tripFrom: { stopId: "lu_1", lat: 49.47, lon: 6.1 } };
    const metz = { ...lu, tripFrom: { stopId: "lu_2", lat: 49.11, lon: 6.178 } };
    expect(await board(metz, border, sncf)).toEqual([metz, border]);
    expect(await board(lu, border, sncf)).toEqual([once, { ...border, tripFrom: sncf.tripFrom }]);
  });

  describe("a long-distance train at different times in two files", () => {
    // Köln Hbf on 23 Jan 2027: work on the track, and only DELFI's file has the new times
    const amsterdam = { stopId: "nl_1", lat: 52.3791, lon: 4.9003 };
    const arnhem = { stopId: "de_nl:1", lat: 51.9851, lon: 5.8996 };
    const frankfurt = { stopId: "de_1", lat: 50.107, lon: 8.6632 };
    const at = (stopId: string, time: string) => ({
      stopId,
      lat: 50.943,
      lon: 6.9589,
      scheduledDeparture: `2027-01-23T${time}:00Z`,
    });
    const dutch = {
      mode: "HIGHSPEED_RAIL",
      routeShortName: "ICE",
      tripShortName: "121",
      tripId: "20270123_07:05_nl_1",
      headsign: "Frankfurt (M) Hbf",
      tripFrom: amsterdam,
      tripTo: frankfurt,
      realTime: false,
      place: at("nl_2", "08:17"),
    };
    const german = {
      ...dutch,
      routeShortName: "78",
      tripShortName: "000121",
      tripId: "20270123_08:20_de_1",
      headsign: "Frankfurt (Main) Hauptbahnhof",
      tripFrom: arnhem,
      place: at("de_2", "08:26"),
    };
    // it makes DELFI's the board's main file
    const other = {
      ...german,
      tripShortName: "000600",
      tripId: "20270123_08:00_de_2",
      place: at("de_2", "08:30"),
    };

    it("is there once, at the time in the board's main file", async () => {
      const once = { ...german, tripFrom: amsterdam };
      expect(await board(dutch, german, other)).toEqual([once, other]);
      expect(await board(german, dutch, other)).toEqual([once, other]);
      // the earlier one if no file has twice as many trains here: nobody should miss it
      expect(await board(dutch, german)).toEqual([dutch]);
      expect(await board(german, dutch)).toEqual([dutch]);
      const second = { ...dutch, tripShortName: "123", tripId: "z" };
      expect(await board(dutch, second, german, other)).toEqual([dutch, second, other]);
    });

    it("has the destination of the file that knows it to the end", async () => {
      const back = { ...german, headsign: "Arnhem", tripFrom: frankfurt, tripTo: arnhem };
      const far = { ...dutch, headsign: "Amsterdam", tripFrom: frankfurt, tripTo: amsterdam };
      const once = { ...back, headsign: "Amsterdam", tripTo: amsterdam };
      expect(await board(back, other, far)).toEqual([once, other]);
    });

    it("goes to København, not to the border, which is further from Berlin", async () => {
      const berlin = (stopId: string, time: string) => ({
        ...at(stopId, time),
        lat: 52.525,
        lon: 13.3694,
      });
      const rj = {
        ...german,
        tripShortName: "000382",
        headsign: "Padborg st",
        tripFrom: { stopId: "de_cz", lat: 50.7733, lon: 14.201 },
        tripTo: { stopId: "de_dk", lat: 54.8246, lon: 9.3576 },
        place: berlin("de_2", "13:37"),
      };
      const dsb = {
        ...rj,
        tripShortName: "382",
        headsign: "København H",
        tripFrom: { stopId: "dk_1", lat: 50.083, lon: 14.4353 },
        tripTo: { stopId: "dk_2", lat: 55.6728, lon: 12.5646 },
        place: berlin("dk_3", "13:34"),
      };
      const next = { ...rj, tripShortName: "000384", place: berlin("de_2", "15:37") };
      const once = { ...rj, headsign: "København H", tripFrom: dsb.tripFrom, tripTo: dsb.tripTo };
      expect(await board(dsb, rj, next)).toEqual([once, next]);
      expect(await board(rj, dsb, next)).toEqual([once, next]);
    });

    it("goes to the last station, not to the one before that the other file ends at", async () => {
      // the Dutch file knows more of the way, but not its end
      const airport = {
        ...dutch,
        headsign: "Frankfurt Flughafen",
        tripTo: { stopId: "nl_9", lat: 50.0525, lon: 8.5698 },
      };
      const once = { ...german, tripFrom: amsterdam };
      expect(await board(airport, german, other)).toEqual([once, other]);
      const sameTime = {
        ...airport,
        place: { ...airport.place, scheduledDeparture: german.place.scheduledDeparture },
      };
      expect(await board(sameTime, german, other)).toEqual([once, other]);
    });

    it("arrives once too, from where it really starts", async () => {
      const ends = (row: typeof german, time: string) => {
        const { scheduledDeparture: _, ...here } = row.place;
        const place = { ...here, scheduledArrival: `2027-01-23T${time}:00Z` };
        return { ...row, tripTo: { ...here, stopId: "x" }, place };
      };
      const [a, b, c] = [ends(dutch, "08:12"), ends(german, "08:21"), ends(other, "08:25")];
      const once = { ...b, tripFrom: amsterdam };
      expect(await board(a, b, c)).toEqual([once, c]);
      expect(await board(b, a, c)).toEqual([once, c]);
      // it goes on in one of the files
      expect(await board({ ...dutch, place: { ...dutch.place, ...a.place } }, b, c)).toHaveLength(
        2,
      );
      const late = { ...b, realTime: true };
      expect(await board(a, late, c)).toEqual([a, late, c]);
      // at Berlin on the way to Praha: from København, not from the border, which is further away
      const berlin = { lat: 52.525, lon: 13.3694 };
      const border = {
        ...b,
        tripFrom: { stopId: "de_dk", lat: 54.8246, lon: 9.3576 },
        tripTo: { stopId: "de_x", lat: 50.083, lon: 14.4353 },
        place: { ...b.place, ...berlin },
      };
      const dsb = {
        ...border,
        tripShortName: "121",
        tripFrom: { stopId: "dk_2", lat: 55.6728, lon: 12.5646 },
        place: { ...border.place, stopId: "dk_3" },
      };
      const rows = await board(border, { ...border, tripShortName: "5", tripId: "z" }, dsb);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ tripFrom: dsb.tripFrom });
    });

    it("is joined with a third file's that has one of the times", async () => {
      const third = { ...dutch, tripId: "x", place: at("at_2", "08:17") };
      expect(await board(dutch, third, german, other)).toEqual([
        { ...german, tripFrom: amsterdam },
        other,
      ]);
      // the two of one time are one, whatever happens to the other
      const late = { ...german, realTime: true };
      expect(await board(dutch, third, late, other)).toHaveLength(3);
    });

    it("stays twice when it may be two trains, or a live report is about one of the times", async () => {
      const pairs = [
        [dutch, { ...german, tripShortName: "000123" }],
        [dutch, { ...german, place: at("de_2", "08:58") }],
        [dutch, { ...german, tripFrom: frankfurt, tripTo: arnhem }],
        [dutch, { ...german, tripFrom: undefined }],
        [dutch, { ...german, place: { ...german.place, lat: 50.96 } }],
        [dutch, { ...german, realTime: true }],
        // two operators of one country
        [
          { ...dutch, place: at("fr-a_2", "08:17") },
          { ...german, place: at("fr-b_2", "08:26") },
        ],
        [{ ...dutch, cancelled: true }, german],
        // one file has the number twice
        [dutch, german, { ...german, tripId: "y", place: at("de_2", "08:28") }],
        // a regional train, which may have a line's number
        [dutch, german].map((row) => ({ ...row, mode: "REGIONAL_RAIL" })),
      ];
      for (const rows of pairs) {
        const sent = JSON.parse(JSON.stringify(rows));
        expect(await board(...rows)).toEqual(sent);
      }
    });
  });

  // Annemasse on 29 Dec 2026: the town's own file and the Swiss one
  const own = {
    mode: "BUS",
    routeShortName: "T1",
    routeColor: "e2001a",
    tripId: "20261229_05:00_fr-tac_1",
    headsign: "Altéa P+R",
    tripFrom: { stopId: "fr-tac_0", lat: 46.1851, lon: 6.2098 },
    tripTo: { stopId: "fr-tac_9", lat: 46.2003, lon: 6.2891 },
    realTime: false,
    place: {
      stopId: "fr-tac_1",
      lat: 46.1995,
      lon: 6.2365,
      scheduledDeparture: "2026-12-29T04:10:00Z",
    },
  };
  const { routeColor: _, ...plain } = own;
  const copy = {
    ...plain,
    tripId: "20261229_05:00_ch_1",
    headsign: "Cranves-Sales, Altéa P+R",
    tripFrom: { stopId: "ch_0", lat: 46.1862, lon: 6.2095 },
    tripTo: { stopId: "ch_9", lat: 46.2018, lon: 6.2895 },
    place: { ...own.place, stopId: "ch_1", lat: 46.2002 },
  };
  type Bus = Omit<typeof own, "routeColor">;
  /** The bus this many minutes later. */
  const later = <T extends Bus>(row: T, minutes: number): T => ({
    ...row,
    tripId: row.tripId.replace("05:00", `05:0${minutes}`),
    place: { ...row.place, scheduledDeparture: `2026-12-29T04:1${minutes}:00Z` },
  });

  it("shows a bus that two countries' files have once, with its colour", async () => {
    expect(await board(copy, own)).toEqual([own]);
    expect(await board(own, copy)).toEqual([own]);
    // "T3a" in one file, "3A" in the other
    const other = { ...copy, routeShortName: "3A" };
    expect(await board({ ...own, routeShortName: "T3a" }, other)).toHaveLength(1);
    // the board's main file before the colour
    const more = { ...later(copy, 5), routeShortName: "8" };
    expect(await board(own, copy, more)).toEqual([copy, more]);
    // after midnight, still the day before's timetable in one file
    const night = { ...own, tripId: "20261228_29:00_fr-tac_1" };
    expect(await board(night, copy)).toEqual([night]);
    // three files
    const third = {
      ...copy,
      tripId: "20261229_05:00_de_1",
      place: { ...copy.place, stopId: "de_1" },
    };
    expect(await board(third, copy, own)).toEqual([own]);
  });

  it("shows a bus once that two files give the same number, wherever they put its last stop", async () => {
    const far = { ...copy, tripTo: { ...copy.tripTo, lat: 46.2075 } };
    const sncf = { ...own, tripShortName: "30217" };
    expect(await board(sncf, { ...far, tripShortName: "030217" })).toEqual([sncf]);
    const others = [
      { ...far, tripShortName: "30219" },
      far,
      // the same number on the next bus, at another stop, on another line
      { ...later(far, 2), tripShortName: "30217" },
      { ...far, tripShortName: "30217", place: { ...far.place, lat: 46.2012 } },
      { ...far, tripShortName: "30217", routeShortName: "T2" },
    ];
    for (const other of others) expect(await board(sncf, other)).toEqual([sncf, other]);
    const short = { ...far, tripShortName: "12" };
    expect(await board({ ...own, tripShortName: "12" }, short)).toHaveLength(2);
  });

  it("keeps a bus's live report, and both when there are two", async () => {
    const live = { ...copy, realTime: true };
    expect(await board(own, live)).toEqual([live]);
    const cancelled = { ...own, tripCancelled: true };
    expect(await board(cancelled, live)).toEqual([cancelled, live]);
    const alerts = [{ headerText: "Travaux" }];
    const notices = [{ title: "Travaux" }];
    expect(await board(own, { ...copy, alerts })).toEqual([{ ...own, notices }]);
  });

  it("pairs buses that follow each other every minute with the closest", async () => {
    const next = later(own, 1);
    const nextCopy = { ...later(copy, 1), realTime: true };
    expect(await board(own, next, copy, later(copy, 1))).toEqual([own, next]);
    expect(await board(own, nextCopy, next)).toEqual([own, nextCopy]);
    const late = { ...copy, realTime: true };
    expect(await board(own, later(copy, 1), next, late)).toEqual([next, late]);
  });

  it("leaves buses alone that may be different ones", async () => {
    const elsewhere = { stopId: "ch_8", lat: 46.18, lon: 6.27 };
    const loop = { ...own, tripTo: own.tripFrom };
    const pairs = [
      [own, { ...copy, routeShortName: "T2" }],
      [own, { ...copy, routeShortName: "T1B" }],
      [own, { ...copy, tripTo: elsewhere }],
      [own, { ...copy, tripTo: { ...copy.tripTo, lat: 46.2055 } }],
      [own, { ...copy, tripFrom: elsewhere }],
      [own, { ...copy, tripFrom: undefined }],
      // Basel's tram 3: another tram two minutes behind, at this minute one stop further
      [own, { ...copy, tripId: "20261229_05:02_ch_1" }],
      [own, { ...copy, place: { ...copy.place, lat: 46.2012 } }],
      [own, later(copy, 2)],
      [own, { ...copy, place: later(copy, 2).place }],
      [own, { ...copy, mode: "TRAM" }],
      [own, { ...own, tripId: "20261229_05:00_fr-tac_2" }],
      [
        { ...own, routeShortName: "" },
        { ...copy, routeShortName: "" },
      ],
      // both ways round a loop
      [loop, { ...copy, tripTo: copy.tripFrom, headsign: "the other way" }],
    ];
    for (const rows of pairs) expect(await board(...rows)).toEqual(rows);
  });

  it("chooses a train's listing without its colour or the buses beside it", async () => {
    const de = { ...delfi, tripTo: { stopId: "de_x", lat: 48.8767, lon: 2.3584 } };
    const fr = { ...de, routeColor: "0749ff", place: { ...de.place, stopId: "fr-tac_7" } };
    expect(await board(de, fr, own, later(own, 5))).toEqual([de, own, later(own, 5)]);
  });
});
