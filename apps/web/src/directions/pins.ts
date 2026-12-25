import { stateFromUrl } from "../lib/url.ts";
import { cleanName } from "../place/lists.ts";

/*
 * Pinned trips: "my way to work", always from now. A pin is the trip's query, as a link has it
 * (`dir=…&names=…&mode=…`), and the user's own name for the trip is one more parameter of it. So a
 * version of the app that knows no names reads the same list and opens the same trips. The name is
 * only in the pin: opening it makes the address anew, without. Android: core/text/Pins.kt.
 */

const NAME = "title";
/** The times on the clock were for one day. How long to stay at a stop belongs to the trip. */
const TIMES = ["at", "arrive", "after", "by"];
export const MAX_PIN_NAME = 60;
/** Of an imported pin: more than ten places with long names need. */
const MAX_LENGTH = 4000;

/** The user's name for a trip; empty for none. */
export const pinName = (pin: string): string =>
  cleanName(new URLSearchParams(pin).get(NAME) ?? "", MAX_PIN_NAME);

/** The trip under another name; an empty one takes it away. */
export function renamedPin(pin: string, name: string): string {
  const params = new URLSearchParams(pin);
  const clean = cleanName(name, MAX_PIN_NAME);
  if (clean) params.set(NAME, clean);
  else params.delete(NAME);
  return params.toString();
}

/** The same for every way to write the trip, whatever it is called. */
function tripKey(pin: string): string {
  const params = new URLSearchParams(pin);
  params.delete(NAME);
  params.sort();
  return params.toString();
}

/** The pin of this trip, if there is one. */
export function pinOf(pins: string[], trip: string): string | undefined {
  const key = tripKey(trip);
  return pins.find((p) => tripKey(p) === key);
}

/** The pins in a backup or transfer link (`toGeoJSON`). User input: anything else is left out. */
export function readPins(text: string): string[] {
  let found: unknown;
  try {
    found = (JSON.parse(text) as { trips?: unknown } | null)?.trips;
  } catch {
    return []; // a GPX or KML file
  }
  if (!Array.isArray(found)) return [];
  return found.flatMap((pin) => {
    if (typeof pin !== "string" || pin.length > MAX_LENGTH) return [];
    const params = new URLSearchParams(pin);
    for (const key of TIMES) params.delete(key);
    const { view, waypoints } = stateFromUrl(params.toString());
    if (view !== "directions" || !waypoints.at(-1)) return [];
    return [renamedPin(params.toString(), pinName(pin))];
  });
}

/**
 * The pins with imported ones after them. One that is pinned already keeps its place and its name,
 * and takes the imported name if it has none. `pins` itself when there is nothing to do.
 */
export function mergePins(pins: string[], imported: string[]): { pins: string[]; changed: number } {
  const next = [...pins];
  let changed = 0;
  for (const pin of imported) {
    const own = pinOf(next, pin);
    if (own === undefined) next.push(pin);
    else if (!pinName(own) && pinName(pin)) next[next.indexOf(own)] = renamedPin(own, pinName(pin));
    else continue;
    changed++;
  }
  return changed ? { pins: next, changed } : { pins, changed };
}
