import { readFile } from "node:fs/promises";
import { type LatLon, metresPerDegLon, projectOnSegment } from "./geo.ts";

interface Exit extends LatLon {
  label: string;
}

/** scripts/data/transit-exits.py keys exits by the platform they can be reached from. */
export type StationExits = Map<string, Exit[]>;

export async function loadStationExits(file: string): Promise<StationExits> {
  const exits: StationExits = new Map();
  try {
    const data = JSON.parse(await readFile(file, "utf8"));
    for (const [platform, rows] of Object.entries(data)) {
      if (!Array.isArray(rows)) continue;
      const valid = rows.filter(
        (e) => Number.isFinite(e?.lat) && Number.isFinite(e.lon) && typeof e.label === "string",
      );
      if (valid.length) exits.set(platform, valid);
    }
  } catch {
    // Older imports and feeds without pathways have no file.
  }
  return exits;
}

/**
 * First exit close to the walk from the platform. Skip the straight connectors to the
 * timetable coordinate and the destination (tree.path). The line has no floor information:
 * this is a nearby exit, not a claim that the walk goes through it or is step-free.
 */
export function nearbyExit(
  exits: Exit[] | undefined,
  shape: Array<[number, number]>,
): string | undefined {
  if (!exits?.length) return undefined;
  for (let i = 2; i < shape.length - 1; i++) {
    const a = shape[i - 1];
    const b = shape[i];
    if (!a || !b) continue;
    const kx = metresPerDegLon(a[0]);
    let label: string | undefined;
    for (const e of exits) {
      if (projectOnSegment(e.lat, e.lon, a[0], a[1], b[0], b[1], kx).distM > 5) continue;
      if (label && label !== e.label) return undefined;
      label = e.label;
    }
    if (label) return label;
  }
  return undefined;
}
