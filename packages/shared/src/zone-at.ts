import type { Position } from "./index.ts";
import { REGION_TIME_ZONE } from "./week.ts";
import { zoneLookup, zoneOfSquare } from "./zone.ts";
import { ZONE_BORDERS } from "./zone-borders.ts";

const lookup = zoneLookup(ZONE_BORDERS);

/**
 * The time zone of a point (zone.ts): the grid's where the whole square degree keeps one clock,
 * else which side of the border it is on. Outside Europe the region's.
 *
 * Its borders are 70 kB: the web app loads this module only near one (lib/zone.ts there).
 */
export function zoneAt(p: Position): string {
  const square = zoneOfSquare(p);
  if (!square) return REGION_TIME_ZONE;
  return square.sure ? square.zone : lookup(p);
}
