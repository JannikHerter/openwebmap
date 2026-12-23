import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { loadStationExits, nearbyExit } from "../src/exits.ts";

// Starts Python, which can take over 5 s on a busy machine. Same timeout as the scripts
// project in vitest.config.ts.
it("follows directed pathways inside one station, stopping at street exits", {
  timeout: 60_000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-exits-"));
  try {
    writeFileSync(
      join(dir, "stops.txt"),
      `stop_id,location_type,parent_station,stop_desc,stop_lat,stop_lon
platform,0,station,,,
hall,3,station,,,
lift,2,station,"Zugang Platz, Aufzug",52.52107,13.412632
track,2,station,Zugang Gl. 81 Süd,52.52107,13.412632
in,2,station,Zugang Rolltreppe,52.52107,13.412632
outside,2,station,Zugang Süd,52.52107,13.412632
other,2,neighbour,Zugang Nord,52.52107,13.412632
`,
    );
    writeFileSync(
      join(dir, "pathways.txt"),
      `from_stop_id,to_stop_id,is_bidirectional
hall,platform,1
hall,lift,0
hall,track,1
in,hall,0
lift,outside,1
hall,other,1
`,
    );
    const script = resolve(import.meta.dirname, "../../../scripts/data/transit-exits.py");
    const file = join(dir, "station-exits.json");
    writeFileSync(file, execFileSync("python3", ["-I", script, dir]));
    const exits = await loadStationExits(file);
    expect(exits.get("de_platform")).toEqual([
      { lat: 52.52107, lon: 13.412632, label: "Platz, Aufzug" },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("matches the Alexanderplatz walk near the U5/U8 lift, not a closer door off the path", () => {
  // Simplified DELFI e.V. (CC BY 4.0) exits and OSM walk from platform 3, lat/lon.
  const hall = { lat: 52.52133, lon: 13.411867, label: "Dircksen-/Rathausstraße" };
  const lift = { lat: 52.52107, lon: 13.412632, label: "Alexanderplatz, U5/U8" };
  const walk: Array<[number, number]> = [
    [52.52152, 13.411226],
    [52.52145, 13.411433],
    [52.521273, 13.411737],
    [52.521076, 13.412017],
    [52.520971, 13.412285],
    [52.521064, 13.41259],
    [52.521006, 13.412674],
    [52.521981, 13.413636],
  ];
  expect(nearbyExit([hall, lift], walk)).toBe(lift.label);
  expect(nearbyExit([hall], walk)).toBeUndefined();
  // A straight connector from a stop to the network is not a routed path.
  expect(nearbyExit([lift], walk.slice(-3))).toBeUndefined();
  expect(nearbyExit([lift, { ...lift, label: "Stairs" }], walk)).toBeUndefined();
});
