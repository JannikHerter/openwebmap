/**
 * How far off is the tide a place card shows? (src/tides/near.ts, docs/data-sources/tides.md)
 *
 *   node apps/places/scripts/tides-near.ts [<tides.json>] [--shift=10,15]
 *
 * Reads what a running places service keeps (data/places-cache/tides.json), asks no publisher.
 * Each station in turn is taken away and treated as a place whose true tide we know: does the
 * rule, with the stations that are left, answer there, and how many minutes off is it?
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MAX_SHIFT_MIN,
  MIN_RANGE_CM,
  rangeOf,
  shiftMin,
  stationFor,
  type TideStation,
  withReach,
} from "../src/tides/near.ts";

const args = process.argv.slice(2);
const file =
  args.find((a) => !a.startsWith("--")) ??
  resolve(import.meta.dirname, "../../../data/places-cache/tides.json");
const shifts = (args.find((a) => a.startsWith("--shift=")) ?? `--shift=${MAX_SHIFT_MIN}`)
  .slice(8)
  .split(",");
const loaded = JSON.parse(readFileSync(file, "utf8")) as Array<
  [string, { stations: TideStation[] }]
>;
const stations = loaded.flatMap(([, l]) => l.stations);
const tidal = stations.filter((s) => (rangeOf(s.events) ?? 0) >= MIN_RANGE_CM);
console.log(
  `${stations.length} stations, ${tidal.length} with ${MIN_RANGE_CM} cm between high and low`,
);

const report = (name: string, off: Array<{ min: number; text: string }>, asked: number) => {
  off.sort((a, b) => a.min - b.min);
  const at = (p: number) => off[Math.min(off.length - 1, Math.floor(off.length * p))]?.min ?? 0;
  console.log(
    `${name}: ${off.length} of ${asked} answered, minutes off: median ${at(0.5).toFixed(0)}, 90% ${at(0.9).toFixed(0)}, 95% ${at(0.95).toFixed(0)}, most ${at(1).toFixed(0)}`,
  );
  console.log(
    `  ${off
      .slice(-4)
      .reverse()
      .map((o) => o.text)
      .join("\n  ")}`,
  );
};

for (const shift of shifts.map(Number)) {
  const off: Array<{ min: number; text: string }> = [];
  const nearest: typeof off = [];
  for (const place of tidal) {
    const others = stations.filter((s) => s !== place);
    for (const [found, reaching] of [
      [off, withReach(others, shift)],
      // for comparison: the nearest within 10 km, whatever its neighbours say
      [nearest, others.map((s) => ({ ...s, reachM: 10_000 }))],
    ] as const) {
      const near = stationFor(reaching, place.lon, place.lat);
      const min = near && shiftMin(place, near.station);
      if (near && min !== undefined)
        found.push({
          min,
          text: `${min.toFixed(0)} min: ${place.name} from ${near.station.name}, ${(near.distanceM / 1000).toFixed(1)} km`,
        });
    }
  }
  report(`within ${shift} minutes`, off, tidal.length);
  if (shift === Number(shifts[0])) report("the nearest within 10 km", nearest, tidal.length);
}
