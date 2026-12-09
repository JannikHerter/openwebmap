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
 * Routes that are one line in both directions: same mode, ref and network (refs repeat from
 * town to town). Undefined without ref or network.
 */
export function siblingKey(
  line: Line,
  tags: Record<string, string>,
  master: Record<string, string> | undefined,
): string | undefined {
  const network = tags.network ?? master?.network;
  return line.ref && network ? `${line.mode}|${line.ref}|${network}` : undefined;
}

/**
 * Often only one direction's relation has a colour. A route without one takes the colour its
 * siblings agree on; with none or several it keeps the mode's default. `colours`: the colours
 * mapped on its siblings.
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
  const byKey = new Map<string, number[]>();
  for (const [i, w] of ways.entries()) {
    push(byKey, w.lines.join(","), i);
  }
  const chains: Chain[] = [];
  const used = new Uint8Array(ways.length);
  for (const members of byKey.values()) {
    // node → the ways of this line set that end there (a closed way twice)
    const ends = new Map<number, number[]>();
    for (const i of members) {
      const w = ways[i] as Way;
      for (const n of [w.first, w.last]) push(ends, n, i);
    }
    const next = (node: number, from: number): number | undefined => {
      const at = ends.get(node);
      if (at?.length !== 2) return undefined;
      const other = at[0] === from ? at[1] : at[0];
      return other === undefined || other === from || used[other] ? undefined : other;
    };
    for (const start of members) {
      if (used[start]) continue;
      used[start] = 1;
      const w0 = ways[start] as Way;
      const coords = [...w0.coords];
      let from = w0.first;
      let to = w0.last;
      // forwards from the end
      for (let cur = start, n = next(to, cur); n !== undefined; n = next(to, cur)) {
        used[n] = 1;
        const w = ways[n] as Way;
        const forward = w.first === to;
        appendCoords(coords, w.coords, forward);
        to = forward ? w.last : w.first;
        cur = n;
      }
      // backwards from the start: each way turned to end where the chain begins
      const before: number[][] = [];
      for (let cur = start, n = next(from, cur); n !== undefined; n = next(from, cur)) {
        used[n] = 1;
        const w = ways[n] as Way;
        const forward = w.last === from;
        before.push(forward ? w.coords : reversePoints(w.coords));
        from = forward ? w.first : w.last;
        cur = n;
      }
      const head: number[] = [];
      // the nearest way was found first; the shared point once
      for (let k = before.length - 1; k >= 0; k--) {
        const pts = before[k] as number[];
        for (let i = 0; i < pts.length - 2; i++) head.push(pts[i] as number);
      }
      chains.push({
        from,
        to,
        coords: head.length ? head.concat(coords) : coords,
        lines: w0.lines,
      });
    }
  }
  return chains;
}

/** Adds a way's points after the chain's (the shared point once). */
function appendCoords(chain: number[], way: number[], forward: boolean) {
  const pts = forward ? way : reversePoints(way);
  for (let i = 2; i < pts.length; i++) chain.push(pts[i] as number);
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
  const at = new Map<number, number[]>();
  for (const [i, c] of chains.entries()) {
    push(at, c.from, i);
    if (c.to !== c.from) push(at, c.to, i);
  }
  const shares = (a: Chain, b: Chain) => a.lines.some((l) => b.lines.includes(l));
  const done = new Uint8Array(chains.length);
  for (let s = 0; s < chains.length; s++) {
    if (done[s]) continue;
    done[s] = 1;
    const queue = [s];
    while (queue.length) {
      const c = chains[queue.pop() as number] as Chain;
      for (const [node, outward] of [
        [c.to, true],
        [c.from, false],
      ] as const)
        for (const j of at.get(node) ?? []) {
          if (done[j]) continue;
          const d = chains[j] as Chain;
          if (!shares(c, d)) continue;
          // outward: d should start here; inward: d should end here
          if (outward ? d.from !== node : d.to !== node) reverseChain(d);
          done[j] = 1;
          queue.push(j);
        }
    }
  }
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
