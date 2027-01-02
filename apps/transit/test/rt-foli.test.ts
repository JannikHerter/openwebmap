import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { field } from "../src/gtfs-rt.ts";
import { prepareRt, RtRelay } from "../src/realtime.ts";
import { loadRtIndex, type RtIndex } from "../src/rt-calls.ts";
import { foliRoutes } from "../src/rt-foli.ts";

const json = (v: unknown) => Buffer.from(JSON.stringify(v));
const dir = mkdtempSync(join(tmpdir(), "foli-"));
const feeds = [
  { id: "fi-1", adapter: "foli-alerts", url: "https://data.foli.fi/alerts" },
  { id: "fi-2", adapter: "foli", url: "https://data.foli.fi/siri/vm" },
] as const;
let index: RtIndex;
beforeAll(() => {
  const fi = join(dir, "feeds", "fi");
  mkdirSync(fi, { recursive: true });
  mkdirSync(join(dir, "data"));
  writeFileSync(join(dir, "data", "gtfsrt-feeds.json"), json(feeds));
  const table = (name: string, ...rows: string[]) =>
    writeFileSync(join(fi, `${name}.txt`), `${rows.join("\n")}\n`);
  table(
    "agency",
    "agency_id,agency_name,agency_timezone",
    "33,FÖLI / Seutu+ (Waltti),Europe/Helsinki",
    "72,FÖLI Turun seudun joukkoliikenne,Europe/Helsinki",
  );
  table(
    "routes",
    "route_id,agency_id,route_type,route_short_name,route_long_name",
    "other,33,3,9,A-B",
    "national,72,3,9,A-B",
    "r,72,3,7,A-C",
    "s,72,3,7,A-C",
  );
  table("stops", "stop_id,stop_code", "a,120", "b,121", "c,122");
  table(
    "trips",
    "trip_id,route_id,direction_id,service_id",
    "t,national,0,night",
    "x,other,0,night",
    "duplicate,national,0,extra",
  );
  table(
    "calendar_dates",
    "service_id,date,exception_type",
    "night,20261227,1",
    "night,20261228,2",
    "night,20261229,1",
    "extra,20261229,1",
  );
  table(
    "stop_times",
    "trip_id,stop_sequence,stop_id,arrival_time,departure_time",
    ...["t", "x", "duplicate"].flatMap((id) => [
      `${id},9,c,25:20:00,25:20:00`,
      `${id},0,a,25:10:00,25:10:00`,
      `${id},4,b,25:15:00,25:16:00`,
    ]),
  );
  execFileSync("python3", [
    "-I",
    join(import.meta.dirname, "../../../scripts/data/transit-realtime.py"),
    dir,
    "2026-12-28",
  ]);
  index = loadRtIndex(join(dir, "data", "gtfsrt.sqlite")) as RtIndex;
}, 60000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const route = {
  route_id: "18",
  agency_id: "1",
  route_type: 3,
  route_short_name: "9",
  route_long_name: "A-B",
};
const directory = json([
  route,
  { ...route, route_id: "19", agency_id: "3" },
  { ...route, route_id: "20", route_short_name: "7", route_long_name: "A-C" },
]);
const routes = foliRoutes(directory);
const now = Date.parse("2026-12-27T23:10:00Z") / 1000; // 01:10 on the 28th in Turku
const header = field(1, [field(1, "2.0"), field(3, now)]);
const terminal = {
  visitnumber: 3,
  stoppointref: "122",
  aimedarrivaltime: now + 600,
  aimeddeparturetime: now + 600,
  expectedarrivaltime: now + 720,
  expecteddeparturetime: now + 720,
};
const bus = {
  monitored: true,
  recordedattime: now,
  validuntiltime: now + 60,
  publishedlinename: "9",
  originref: "120",
  originaimeddeparturetime: now,
  __directionid: "0",
  __routeref: "18",
  destinationref: "122",
  destinationaimedarrivaltime: now + 600,
  next_visitnumber: 2,
  next_stoppointref: "121",
  next_aimedarrivaltime: now + 300,
  next_aimeddeparturetime: now + 360,
  next_expectedarrivaltime: now + 425,
  next_expecteddeparturetime: now + 480,
  onwardcalls: [terminal],
};
const vm = (vehicles: unknown) =>
  json({
    sys: "VM",
    status: "OK",
    servertime: now,
    result: { responsetimestamp: now, status: true, moredata: false, vehicles },
  });
const predict = (vehicles: unknown) =>
  prepareRt({ ...feeds[1], foliRoutes: routes }, vm(vehicles), now * 1000, index);

it("uses the previous service date, national trip, stop IDs and nonconsecutive sequences", () => {
  const result = predict({ v: bus });
  expect(result.expires).toBe((now + 60) * 1000);
  expect(result.body).toEqual(
    Buffer.concat([
      header,
      field(2, [
        field(1, "t"),
        field(3, [
          field(1, [field(1, "t"), field(3, "20261227"), field(5, "national")]),
          field(2, [
            field(1, 4),
            field(4, "b"),
            field(2, field(2, now + 425)),
            field(3, field(2, now + 480)),
          ]),
          field(2, [field(1, 9), field(4, "c"), field(2, field(2, now + 720))]),
          field(4, now),
        ]),
      ]),
    ]),
  );
  // The next day doesn't run. The day after has two indistinguishable runs.
  for (const days of [1, 2])
    expect(index.foli?.("fi", "9", "120", now + 86400 * days)).toBeUndefined();
});

it("drops a whole forecast if either the vehicle or one remaining call is unsafe", () => {
  for (const change of [
    { monitored: false },
    { validuntiltime: now },
    { recordedattime: now - 91 },
    { recordedattime: now + 6 },
    { __directionid: "1" },
    { __routeref: "19" },
    { originref: "121" },
    { destinationref: "121" },
    { next_visitnumber: 1 },
    { next_expectedarrivaltime: now - 1 },
    { next_expecteddeparturetime: now + 800 },
    { onwardcalls: [] },
    { onwardcalls: [{ ...terminal, aimedarrivaltime: now + 601 }] },
    { onwardcalls: [{ ...terminal, stoppointref: "121" }] },
    {
      onwardcalls: [
        { ...terminal, expectedarrivaltime: now + 9000, expecteddeparturetime: now + 9000 },
      ],
    },
  ])
    expect(predict({ v: { ...bus, ...change } }).body, JSON.stringify(change)).toEqual(header);
  expect(predict({ a: bus, b: bus }).body).toEqual(header);
});

const message = {
  message_id: 12,
  message: "Poikkeus",
  isactive: true,
  channel_gtfsrt: true,
  affected_routes: ["18", "19", "20"],
  affected_stops: [],
  repeat: [[now - 600, now + 600]],
};
it("sends active route notices only, without broadening stop or ambiguous line notices", () => {
  const messages = [
    message,
    ...[
      { affected_routes: ["19"] },
      { affected_routes: ["20"] },
      { affected_stops: ["120"] },
      { channel_gtfsrt: false },
      { isactive: false },
      { repeat: [[now - 300, now]] },
    ].map((m) => ({ ...message, ...m })),
  ];
  const result = prepareRt(
    { ...feeds[0], foliRoutes: routes },
    json({ servertime: now, messages }),
    now * 1000,
    index,
  );
  expect(result.body).toEqual(
    Buffer.concat([
      header,
      field(2, [
        field(1, "12"),
        field(5, [
          field(1, [field(1, now - 600), field(2, now + 600)]),
          field(5, field(2, "national")),
          field(10, field(1, [field(1, "Poikkeus"), field(2, "fi")])),
        ]),
      ]),
    ]),
  );
});

it("shares the route directory and expires forecasts even on a 304", async () => {
  let t = now;
  const requests: string[] = [];
  const relay = new RtRelay({
    feeds: [...feeds],
    dir,
    userAgent: "test",
    now: () => t * 1000,
    hostGapS: 30,
    prepare: async (cfg, body, at) => prepareRt(cfg, body, at, index),
    fetch: async (url, init) => {
      requests.push(String(url));
      if (new Headers(init?.headers).has("If-None-Match"))
        return new Response(null, { status: 304 });
      return new Response(
        String(url).endsWith("/routes")
          ? directory
          : String(url) === feeds[1].url
            ? vm({ a: bus })
            : json({ servertime: now, messages: [message] }),
        { headers: { etag: '"v1"' } },
      );
    },
  });
  for (t of [now, now + 30]) await relay.pollDue();
  expect(requests).toEqual([feeds[0].url, "https://data.foli.fi/gtfs/v0/routes", feeds[1].url]);
  expect(relay.get("fi-2").status).toBe(200);
  for (t of [now + 60, now + 91]) await relay.pollDue();
  expect(relay.get("fi-1").status).toBe(503);
  expect(relay.get("fi-2").status).toBe(503);
  expect(() =>
    prepareRt({ ...feeds[1], foliRoutes: routes }, vm({ a: bus }), t * 1000, index),
  ).toThrow(/stale/);
});
