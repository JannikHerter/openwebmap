import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import type { MotisLeg } from "../src/motis.ts";
import { loadOccupancy } from "../src/occupancy.ts";

// Starts Python twice, which can take over 5 s on a busy machine. Same timeout as the scripts
// project in vitest.config.ts.
it("matches only the second-class forecast for this train leaving this stop", {
  timeout: 60_000,
}, ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "owm-occupancy-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const archive = join(dir, "forecast.zip");
  const db = join(dir, "occupancy.sqlite");
  const train = (trainNumber: string, occupancyLevel: string) => ({
    trainNumber,
    sections: [
      {
        departureDayShift: 1,
        departureStationName: "Zürich HB",
        departureTime: "00:32:00",
        destinationStationName: "Bern",
        expectedDepartureOccupancies: [
          { fareClass: "firstClass", occupancyLevel: "manySeatsAvailable" },
          { fareClass: "secondClass", occupancyLevel },
        ],
      },
    ],
  });
  const feed = {
    operatorRef: "11",
    opDate: "2026-07-14",
    trains: [
      train("900", "fewSeatsAvailable"),
      train("901", "unknown"),
      train("902", "standingRoomOnly"),
      train("902", "manySeatsAvailable"),
    ],
  };
  execFileSync(
    "python3",
    [
      "-I",
      "-c",
      'import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], "w") as z: z.writestr("2026-07-14/operator-11.json", sys.stdin.buffer.read())',
      archive,
    ],
    { input: JSON.stringify(feed) },
  );
  execFileSync("python3", [
    "-I",
    resolve(import.meta.dirname, "../../../scripts/data/transit-occupancy.py"),
    archive,
    db,
    feed.opDate,
  ]);
  const enrich = loadOccupancy(db, () => {});
  const departure = "2026-07-14T22:32:00Z"; // 00:32 next day in Zürich
  const stop = { lat: 0, lon: 0, name: "Bern" };
  const ride: MotisLeg = {
    mode: "LONG_DISTANCE",
    routeId: "ch_91",
    agencyId: "11",
    tripShortName: "900",
    from: { ...stop, name: "Zürich HB" },
    intermediateStops: [stop],
    to: { ...stop, name: "Lausanne" },
    scheduledStartTime: departure,
    startTime: "2026-07-14T22:34:00Z",
    realTime: true,
    scheduledEndTime: "",
    endTime: "",
    duration: 7200,
    legGeometry: { length: 0, points: "", precision: 6 },
  };
  const legs = [
    ride,
    { ...ride, tripShortName: "901" },
    { ...ride, tripShortName: "902" },
    { ...ride, routeId: "de_91" },
    { ...ride, agencyId: "33" },
    { ...ride, cancelled: true },
    { ...ride, scheduledStartTime: "2026-07-15T22:32:00Z" },
    { ...ride, intermediateStops: [] },
  ];
  enrich?.({
    direct: [],
    itineraries: [{ duration: 7200, startTime: departure, endTime: "", transfers: 0, legs }],
  });
  expect(ride.secondClassDepartureForecast).toBe("fewSeatsAvailable");
  for (const other of legs.slice(1))
    expect(other).not.toHaveProperty("secondClassDepartureForecast");
});
