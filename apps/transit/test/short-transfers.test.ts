import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Motis } from "../src/motis.ts";
import { loadShortTransfers, type ShortTransfers } from "../src/short-transfers.ts";

const root = mkdtempSync(join(tmpdir(), "short-transfers-"));
let check: ShortTransfers;
beforeAll(() => {
  const feed = join(root, "feeds", "test");
  mkdirSync(feed, { recursive: true });
  mkdirSync(join(root, "data"));
  writeFileSync(join(feed, "stops.txt"), "stop_id,parent_station\nC,Station\nE,\n");
  writeFileSync(
    join(feed, "transfers.txt"),
    `from_stop_id,to_stop_id,transfer_type,min_transfer_time,from_trip_id,to_trip_id,from_route_id,to_route_id
C,C,2,0,P_1,R,,
C,C,2,241,,,,
C,E,2,600,,,,
Station,E,1,,,,1,2
C,E,2,61,P_1,,,2
`,
  );
  execFileSync("python3", [
    "-I",
    resolve(import.meta.dirname, "../../../scripts/data/transit-short-transfers.py"),
    root,
    "test",
  ]);
  const rules = loadShortTransfers(join(root, "data", "short-transfers.sqlite"));
  if (!rules) throw new Error("Missing transfer rules");
  check = rules;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const at = (min: number) => new Date(Date.UTC(2026, 11, 29, 8, min)).toISOString();
function change(arriving: string, onward: string, gap: number, stop = "test_C") {
  return {
    startTime: at(0),
    endTime: at(19 + gap),
    transfers: 1,
    legs: [
      {
        tripId: `20261229_08:00_test_${arriving}`,
        routeId: "test_1",
        to: { stopId: "test_C" },
        endTime: at(10),
      },
      { mode: "WALK", duration: 60 },
      {
        tripId: `20261229_08:11_test_${onward}`,
        routeId: "test_2",
        from: { stopId: stop },
        startTime: at(10 + gap),
      },
    ],
  };
}

it.each(["false", "true"])(
  "only the promised pair gets the short change (arriveBy=%s)",
  async (arriveBy) => {
    const requests: string[] = [];
    const early = change("P_1", "R", 1);
    const later = change("Q", "S", 5);
    const motis = new Motis(
      "http://motis",
      async (url, init) => {
        const query = new URL(String(url)).searchParams;
        const from = JSON.parse(String(init?.body)).fromOffsets[0].stopId;
        requests.push(`${from} ${query}`);
        const first = from === "test_A" ? early : change("Q", "R", 1);
        return Response.json({ itineraries: [query.has("minTransferTime") ? later : first] });
      },
      undefined,
      check,
    );
    const q = new URLSearchParams({ arriveBy });
    const ask = async (stopId: string) =>
      (await motis.plan(q, [{ stopId, duration: 0, mode: "WALK" }], [])).itineraries;
    expect(await ask("test_A")).toEqual([early]);
    expect(await ask("test_B")).toEqual([later]);
    expect(requests).toEqual([
      `test_A arriveBy=${arriveBy}`,
      `test_B arriveBy=${arriveBy}`,
      `test_B arriveBy=${arriveBy}&minTransferTime=5`,
    ]);
  },
);

it("takes the wider page when the first one contains only an impossible change", async () => {
  const page = (minute: number) => `LATER|${Date.parse(at(minute)) / 1000}`;
  const later = { ...change("Q", "S", 5), startTime: at(35), endTime: at(59) };
  const motis = new Motis(
    "http://motis",
    async (url) =>
      Response.json(
        String(url).includes("minTransferTime")
          ? { itineraries: [later], nextPageCursor: page(60) }
          : { itineraries: [change("Q", "R", 1)], nextPageCursor: page(30) },
      ),
    undefined,
    check,
  );
  expect(await motis.plan(new URLSearchParams(), [], [])).toEqual({
    itineraries: [later],
    nextPageCursor: page(60),
  });
});

it("checks both trips and every replacement without dropping an allowed change on the same page", async () => {
  const promised = change("P_1", "R", 1);
  const wrong = change("P_1", "S", 4);
  const motis = new Motis(
    "http://motis",
    async (url) =>
      Response.json({
        itineraries: String(url).includes("minTransferTime") ? [wrong] : [promised, wrong],
      }),
    undefined,
    check,
  );
  expect((await motis.plan(new URLSearchParams(), [], [])).itineraries).toEqual([promised]);
});

it("uses the station's timed route pair unless a trip specifies its own rounded minimum", async () => {
  const timed = change("Q", "R", 1, "test_E");
  const short = change("P_1", "R", 1, "test_E");
  const enough = change("P_1", "R", 2, "test_E");
  const motis = new Motis(
    "http://motis",
    async () =>
      Response.json({
        itineraries: [timed, short, enough].map((it, departure) => ({ ...it, departure })),
        debugOutput: { n_departures: 4 },
      }),
    undefined,
    check,
  );
  const departures = [0, 1, 2, 3].map((i) => ({ time: at(i), fromOffsets: [] }));
  const results = await motis.departures(new URLSearchParams(), departures, [], 2500);
  expect(results.map((a) => a?.length)).toEqual([1, undefined, 1, 0]);
});
