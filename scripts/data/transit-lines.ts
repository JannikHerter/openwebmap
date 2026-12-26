/**
 * The public transport layer's lines, from OSM route relations (pure functions; the build is
 * build-transit-lines.ts, the tests apps/web/src/map/transitLines.test.ts).
 *
 * The map draws each line once per stretch of track or road, not once per relation: PTv2
 * maps every direction (and every variant) of a line as its own relation over the same ways,
 * and a trunk carries many lines. So the build collects, per OSM way, the lines that run
 * over it, joins neighbouring ways that carry the same lines into chains, and gives each
 * line of a chain an offset from the middle, so parallel lines lie side by side (a bundle)
 * instead of on top of each other.
 *
 * Groups (each bundled on its own, drawn by its own layers):
 *   rail   regional and long-distance trains: one grey line per chain with the refs
 *   urban  S-Bahn, U-Bahn, Stadtbahn, tram, monorail: one line per line, in its colour, offset
 *   bus    buses and trolleybuses: one line per chain with the refs, width by the number
 *   ferry  ferries: one line per chain
 */

export type Mode =
  | "rail"
  | "suburban"
  | "subway"
  | "light_rail"
  | "tram"
  | "monorail"
  | "bus"
  | "ferry";
export type Group = "rail" | "urban" | "bus" | "ferry";

export const GROUP_OF: Record<Mode, Group> = {
  rail: "rail",
  suburban: "urban",
  subway: "urban",
  light_rail: "urban",
  tram: "urban",
  monorail: "urban",
  bus: "bus",
  ferry: "ferry",
};

/** Lines are ordered in a bundle by mode first (S-Bahn outside, trams inside), then ref. */
const MODE_RANK: Record<Mode, number> = {
  rail: 0,
  suburban: 1,
  subway: 2,
  light_rail: 3,
  monorail: 4,
  tram: 5,
  bus: 6,
  ferry: 7,
};

/** Colour of a line that has none in OSM. */
const DEFAULT_COLOUR: Record<Mode, string> = {
  rail: "#6b7280",
  suburban: "#008d4f",
  subway: "#1d4ed8",
  light_rail: "#7c3aed",
  tram: "#be123c",
  monorail: "#0f766e",
  bus: "#7c3aed",
  ferry: "#0369a1",
};

/** OPL tags (`k=v,k2=v2`, `%hex%` escapes) → object. */
export function parseOplTags(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!text) return out;
  const decode = (s: string) =>
    s.includes("%")
      ? s.replace(/%([0-9a-fA-F]+)%/g, (_, hex: string) =>
          String.fromCodePoint(Number.parseInt(hex, 16)),
        )
      : s;
  for (const pair of text.split(",")) {
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    out[decode(pair.slice(0, eq))] = decode(pair.slice(eq + 1));
  }
  return out;
}

/** Services that hardly ever run, or not for the public. */
const SKIPPED_SERVICES = new Set(["tourism", "tourist", "event", "industrial", "museum"]);
const S_BAHN = /^S\s?\d/;

/** The mode a route relation is drawn as, or undefined for routes this layer leaves out. */
export function modeOf(tags: Record<string, string>): Mode | undefined {
  const service = tags.service ?? "";
  if (service.split(";").some((s) => SKIPPED_SERVICES.has(s))) return undefined;
  const ref = tags.ref ?? "";
  const commuter = service === "commuter" || service === "suburban" || S_BAHN.test(ref);
  switch (tags.route) {
    case "train":
      return commuter ? "suburban" : "rail";
    case "light_rail":
      return commuter ? "suburban" : "light_rail";
    case "subway":
      return "subway";
    case "tram":
      return "tram";
    case "monorail":
      return "monorail";
    case "bus":
    case "trolleybus":
      return "bus";
    case "ferry":
      return "ferry";
    default:
      return undefined;
  }
}

/** Long-distance trains show from zoom 5, regional ones later. */
export function isLongDistance(tags: Record<string, string>): boolean {
  const service = tags.service ?? "";
  if (/long_distance|high_speed|international|national|night/.test(service)) return true;
  return /^(ICE|IC|EC|ECE|EN|NJ|TGV|THA|EST|FLX|RJ|RJX|D)\s?\d*$/i.test(
    normalizeRef(tags.ref ?? ""),
  );
}

/** "RE 1" → "RE1", "S 11" → "S11"; refs with several values keep the first. */
export function normalizeRef(ref: string): string {
  const first = ref.split(";")[0]?.trim() ?? "";
  return first.replace(/^([A-Za-zÄÖÜäöü]+)\s+(\d)/, "$1$2");
}

const CSS_COLOURS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  orange: "#ffa500",
  purple: "#800080",
  brown: "#a52a2a",
  gray: "#808080",
  grey: "#808080",
  pink: "#ffc0cb",
  magenta: "#ff00ff",
  fuchsia: "#ff00ff",
  cyan: "#00ffff",
  aqua: "#00ffff",
  navy: "#000080",
  maroon: "#800000",
  olive: "#808000",
  teal: "#008080",
  lime: "#00ff00",
  silver: "#c0c0c0",
  darkgreen: "#006400",
  darkblue: "#00008b",
  darkred: "#8b0000",
  lightblue: "#add8e6",
  lightgreen: "#90ee90",
  violet: "#ee82ee",
  gold: "#ffd700",
};

/** `#rgb`, `#rrggbb`, `rrggbb` or a CSS colour name → `#rrggbb`; undefined if unreadable. */
export function normalizeColour(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  const named = CSS_COLOURS[v];
  if (named) return named;
  const hex = v.startsWith("#") ? v.slice(1) : v;
  if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
  if (/^[0-9a-f]{3}$/.test(hex)) return `#${[...hex].map((c) => c + c).join("")}`;
  return undefined;
}

function channels(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** WCAG relative luminance, 0 (black) … 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Text on a badge of this colour: black or white, whichever contrasts more. */
export function textColourOn(hex: string): "#000000" | "#ffffff" {
  const l = luminance(hex);
  return (l + 0.05) / 0.05 > 1.05 / (l + 0.05) ? "#000000" : "#ffffff";
}

/**
 * The colour on the dark map: very dark lines (black, navy) are mixed with white until they
 * stand out from the dark ground (luminance ≥ 0.12); the others stay as they are.
 */
export function darkVariant(hex: string): string {
  if (luminance(hex) >= 0.12) return hex;
  const [r, g, b] = channels(hex);
  for (let t = 0.1; t <= 1; t += 0.05) {
    const mix = (c: number) => Math.round(c + (255 - c) * t);
    const out = `#${[mix(r), mix(g), mix(b)].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
    if (luminance(out) >= 0.12) return out;
  }
  return "#ffffff";
}

/** One line as the map shows it (all its relations: directions, variants). */
export interface Line {
  mode: Mode;
  ref: string;
  colour: string;
  name: string;
  longDistance: boolean;
}

/**
 * The line a route relation belongs to, with what it lacks taken from its route_master
 * (colour, ref, name are often only there).
 */
export function lineOf(
  tags: Record<string, string>,
  master: Record<string, string> | undefined,
): Line | undefined {
  const mode = modeOf(tags);
  if (!mode) return undefined;
  const ref = normalizeRef(tags.ref ?? master?.ref ?? "");
  const colour = ownColour(tags, master) ?? DEFAULT_COLOUR[mode];
  const name = master?.name ?? tags.name ?? "";
  return { mode, ref, colour, name, longDistance: mode === "rail" && isLongDistance(tags) };
}

/** A route's colour as mapped on it or its route_master (without the mode's default). */
export function ownColour(
  tags: Record<string, string>,
  master: Record<string, string> | undefined,
): string | undefined {
  return normalizeColour(tags.colour) ?? normalizeColour(master?.colour);
}

/**
 * Often only one direction's relation has a colour. A route without one takes the colour its
 * siblings (the routes of its route_master) agree on; with none or several it keeps the mode's
 * default. `colours`: the colours mapped on its siblings.
 */
export function withSiblingColour(line: Line, colours: Set<string> | undefined): Line {
  const [colour] = colours?.size === 1 ? colours : [];
  return colour ? { ...line, colour } : line;
}

/** Lines that look the same are one line: mode, ref (or name without one) and colour. */
export function lineKey(line: Line): string {
  return `${line.mode}|${line.ref || line.name}|${line.colour}`;
}

/** Natural order of refs: "S2" before "S11", "4" before "18". */
export function compareRefs(a: string, b: string): number {
  return a.localeCompare(b, "de", { numeric: true, sensitivity: "base" });
}

export function compareLines(a: Line, b: Line): number {
  return (
    MODE_RANK[a.mode] - MODE_RANK[b.mode] ||
    compareRefs(a.ref, b.ref) ||
    (a.colour < b.colour ? -1 : a.colour > b.colour ? 1 : 0)
  );
}

/** Member roles that are the vehicle's path (not platforms or stops). */
export function isPathRole(role: string): boolean {
  return (
    role === "" ||
    role === "forward" ||
    role === "backward" ||
    role === "hail_and_ride" ||
    role.startsWith("route")
  );
}

/** A way with the lines (indices into the line list) of one group that run over it. */
export interface Way {
  first: number;
  last: number;
  /** lon, lat, lon, lat, … */
  coords: number[];
  /** Sorted, distinct. */
  lines: number[];
}

/** Adds a value to the list under a key. */
function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Ways joined end to end that carry the same lines. */
export interface Chain {
  from: number;
  to: number;
  coords: number[];
  lines: number[];
}

/**
 * Joins ways that carry the same lines into chains, through nodes where exactly two such ways
 * end (a branch that leaves with other lines doesn't stop the trunk). Way directions don't
 * matter: a way is turned round where it runs against the chain.
 */
export function buildChains(ways: Way[]): Chain[] {
  const byKey = new Map<string, WayEnds[]>();
  for (const [i, w] of ways.entries()) {
    push(byKey, w.lines.join(","), { id: i + 1, first: w.first, last: w.last });
  }
  const chains: Chain[] = [];
  for (const members of byKey.values()) {
    for (const { from, to, path, seed } of planChains(members)) {
      const first = ways[(path[seed] as number) - 1] as Way;
      const coords = chainCoords(path, seed, (id) => (ways[id - 1] as Way).coords);
      chains.push({ from, to, coords, lines: first.lines });
    }
  }
  return chains;
}

/** One way in a set. The positive id is its position in the input, starting at 1. */
export interface WayEnds {
  id: number;
  first: number;
  last: number;
}

/**
 * Join one set of ways in input order without their geometry. A negative id in the resulting
 * path means traverse that way backwards. Keep the position of the original way (seed) so
 * both joins keep its copy of the shared point, even when the coordinates disagree. `directed`:
 * a way is never traversed backwards, so a chain has one direction.
 */
export function* planChains(ways: WayEnds[], directed = false) {
  const used = new Uint8Array(ways.length);
  const ends = new Map<number, number[]>();
  for (const [i, w] of ways.entries()) {
    push(ends, w.first, i);
    push(ends, w.last, i); // a closed way twice
  }
  const next = (node: number, from: number, end: "first" | "last"): number | undefined => {
    const at = ends.get(node);
    if (at?.length !== 2) return undefined;
    const other = at[0] === from ? at[1] : at[0];
    if (other === undefined || other === from || used[other]) return undefined;
    return directed && ways[other]?.[end] !== node ? undefined : other;
  };
  for (const [start, w0] of ways.entries()) {
    if (used[start]) continue;
    used[start] = 1;
    const after = [w0.id];
    let from = w0.first;
    let to = w0.last;
    for (let cur = start, n = next(to, cur, "first"); n !== undefined; n = next(to, cur, "first")) {
      used[n] = 1;
      const w = ways[n] as WayEnds;
      const forward = w.first === to;
      after.push(forward ? w.id : -w.id);
      to = forward ? w.last : w.first;
      cur = n;
    }
    const before: number[] = [];
    for (
      let cur = start, n = next(from, cur, "last");
      n !== undefined;
      n = next(from, cur, "last")
    ) {
      used[n] = 1;
      const w = ways[n] as WayEnds;
      const forward = w.last === from;
      before.push(forward ? w.id : -w.id);
      from = forward ? w.first : w.last;
      cur = n;
    }
    yield { from, to, path: before.reverse().concat(after), seed: before.length };
  }
}

/** Read one chain's points in path order, with exactly one copy of each join. */
export function chainCoords(
  path: ArrayLike<number>,
  seed: number,
  read: (id: number) => ArrayLike<number>,
): number[] {
  const coords: number[] = [];
  for (let k = 0; k < path.length; k++) {
    const id = path[k] as number;
    const way = read(Math.abs(id));
    const end = way.length - (k < seed ? 2 : 0);
    for (let i = k > seed ? 2 : 0; i < end; i += 2) {
      const pos = id > 0 ? i : way.length - i - 2;
      coords.push(way[pos] as number, way[pos + 1] as number);
    }
  }
  return coords;
}

export function reversePoints(coords: number[]): number[] {
  const out = new Array<number>(coords.length);
  for (let i = 0; i < coords.length; i += 2) {
    out[coords.length - 2 - i] = coords[i] as number;
    out[coords.length - 1 - i] = coords[i + 1] as number;
  }
  return out;
}

function reverseChain(c: Chain) {
  c.coords = reversePoints(c.coords);
  [c.from, c.to] = [c.to, c.from];
}

/**
 * Turns chains so that a line keeps its side: line-offset is to the right of the line's
 * direction, and a chain drawn against its neighbour would swap the bundle's order where they
 * meet. From each chain the direction spreads to the chains that share a line with it: one
 * that touches its end continues out of it, one that touches its start leads into it.
 * Cycles can't all agree; the first direction wins.
 */
export function orientChains(chains: Chain[]): void {
  const ends = new Float64Array(2 * chains.length);
  for (const [i, c] of chains.entries()) {
    ends[2 * i] = c.from;
    ends[2 * i + 1] = c.to;
  }
  const reverse = chainDirections(ends, (i) => (chains[i] as Chain).lines);
  for (const [i, c] of chains.entries()) if (reverse[i]) reverseChain(c);
}

/**
 * Compute the same traversal before loading any coordinates. Sort endpoint indices by their
 * OSM node id. Stable sort keeps neighbouring chains in input order (including on cycles).
 * The two ends of a closed chain occur side by side, and it can be visited only once.
 */
export function chainDirections(ends: Float64Array, lines: (i: number) => number[]): Uint8Array {
  const ordered = new Uint32Array(ends.length);
  for (let i = 0; i < ordered.length; i++) ordered[i] = i;
  ordered.sort((a, b) => (ends[a] as number) - (ends[b] as number));
  const nodeAt = (i: number) => ends[ordered[i] as number] as number;
  const firstAt = (node: number) => {
    let lo = 0,
      hi = ordered.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (nodeAt(mid) < node) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const n = ends.length / 2;
  const done = new Uint8Array(n);
  const reverse = new Uint8Array(n);
  const queue: number[] = [];
  for (let s = 0; s < n; s++) {
    if (done[s]) continue;
    done[s] = 1;
    queue.push(s);
    while (queue.length) {
      const i = queue.pop() as number;
      const current = lines(i);
      // First continue out of this chain's end, then lead into its start.
      for (const outward of [true, false]) {
        const node = ends[2 * i + (outward !== Boolean(reverse[i]) ? 1 : 0)] as number;
        for (let p = firstAt(node); p < ordered.length && nodeAt(p) === node; p++) {
          const j = (ordered[p] as number) >>> 1;
          if (done[j]) continue;
          const other = lines(j);
          if (!current.some((l) => other.includes(l))) continue;
          if (ends[2 * j + (outward ? 0 : 1)] !== node) reverse[j] = 1;
          done[j] = 1;
          queue.push(j);
        }
      }
    }
  }
  return reverse;
}

/** Offsets of a bundle's lines from its middle, in line widths: 3 lines → -1, 0, 1. */
export function bundleOffsets(count: number): number[] {
  return Array.from({ length: count }, (_, i) => i - (count - 1) / 2);
}

/** "RE1 · RE5 · RB27", at most `max` refs, the rest as "+3". */
export function refList(refs: string[], max: number): string {
  const sorted = [...new Set(refs.filter(Boolean))].sort(compareRefs);
  if (sorted.length <= max) return sorted.join(" · ");
  return `${sorted.slice(0, max).join(" · ")} +${sorted.length - max}`;
}

/** Tippecanoe's minzoom per mode: where the line appears. */
export function minZoomOf(mode: Mode, longDistance: boolean): number {
  switch (mode) {
    case "rail":
      return longDistance ? 5 : 7;
    case "suburban":
      return 8;
    case "subway":
    case "light_rail":
      return 9;
    case "tram":
    case "monorail":
      return 10;
    case "ferry":
      return 8;
    case "bus":
      return 12;
  }
}

/** A station or stop for the stops layer, from a node's tags; undefined if none. */
export function stopOf(
  tags: Record<string, string>,
): { kind: "station" | "halt" | "metro" | "tram"; name: string; minzoom: number } | undefined {
  const name = tags.name;
  if (!name) return undefined;
  const station = tags.station ?? "";
  if (tags.railway === "station" || tags.railway === "halt") {
    if (station === "subway" || station === "light_rail" || tags.subway === "yes")
      return { kind: "metro", name, minzoom: 11 };
    return tags.railway === "halt"
      ? { kind: "halt", name, minzoom: 11 }
      : { kind: "station", name, minzoom: 9 };
  }
  if (tags.railway === "tram_stop") return { kind: "tram", name, minzoom: 13 };
  return undefined;
}
