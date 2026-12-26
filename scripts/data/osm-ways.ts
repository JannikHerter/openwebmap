/**
 * What the themes' builders (pistes.ts, cycleways.ts, trails.ts) share: OSM ways from osmium's OPL export,
 * joined into long lines for tippecanoe, and a table of what each country has.
 */
import { createReadStream } from "node:fs";
import { lines } from "./lines.ts";
import { chainCoords, parseOplTags, planChains } from "./transit-lines.ts";

export type Tags = Record<string, string>;

/** One way with what is drawn of it. */
export interface Drawn<P> {
  props: P;
  /** The OSM nodes at its ends. */
  first: number;
  last: number;
  /** lon, lat, lon, lat, … */
  coords: number[];
}

/**
 * GeoJSON lines, one for all ways in a row that say the same. `directed`: only ways that run the
 * same way are joined, for what is drawn on one side of the line.
 */
export function* joined<P extends object>(
  ways: Drawn<P>[],
  minZoomOf: (props: P) => number,
  directed = false,
) {
  const groups = new Map<string, Drawn<P>[]>();
  for (const way of ways) {
    const key = JSON.stringify(way.props);
    const group = groups.get(key);
    if (group) group.push(way);
    else groups.set(key, [way]);
  }
  for (const group of groups.values()) {
    const { props } = group[0] as Drawn<P>;
    const ends = group.map(({ first, last }, i) => ({ id: i + 1, first, last }));
    for (const { path, seed } of planChains(ends, directed)) {
      const flat = chainCoords(path, seed, (id) => (group[id - 1] as Drawn<P>).coords);
      const coordinates: [number, number][] = [];
      for (let i = 0; i < flat.length; i += 2)
        coordinates.push([flat[i] as number, flat[i + 1] as number]);
      yield {
        type: "Feature",
        tippecanoe: { minzoom: minZoomOf(props) },
        geometry: { type: "LineString", coordinates },
        properties: props,
      };
    }
  }
}

/** OPL fields after the id: `Tk=v Mw1@` → { T: "k=v", M: "w1@" }. */
export function oplFields(line: string): { id: number; f: Record<string, string> } {
  const [id = "", ...rest] = line.split(" ");
  const f: Record<string, string> = {};
  for (const part of rest) if (part) f[part[0] as string] = part.slice(1);
  return { id: Number(id.slice(1)), f };
}

/** `n1x7.1y46.2,n2x7.2y46.3` → its ends and coordinates; nodes the extract lacks are left out. */
export function oplNodes(text: string): Omit<Drawn<never>, "props"> | undefined {
  const coords: number[] = [];
  let first = 0;
  let last = 0;
  for (const m of text.matchAll(/n(\d+)x(-?[\d.]+)y(-?[\d.]+)/g)) {
    last = Number(m[1]);
    first ||= last;
    coords.push(Number(m[2]), Number(m[3]));
  }
  return coords.length >= 4 ? { first, last, coords } : undefined;
}

/**
 * Ways that signed routes run over, by the way's id: 3 international or national, 2 regional,
 * 1 local. Their lines are drawn over a theme's.
 */
export async function routesOn(relationsOpl: string, kinds: string[]) {
  const over = new Map<number, number>();
  for await (const line of lines(createReadStream(relationsOpl))) {
    if (!line) continue;
    const { f } = oplFields(line);
    const tags = parseOplTags(f.T ?? "");
    if (!kinds.includes(tags.route ?? "")) continue;
    const network = tags.network ?? "";
    const level = /^[in][cw]n$/.test(network) ? 3 : /^r[cw]n$/.test(network) ? 2 : 1;
    for (const [, way] of (f.M ?? "").matchAll(/(?:^|,)w(\d+)@/g))
      over.set(Number(way), Math.max(level, over.get(Number(way)) ?? 0));
  }
  return over;
}

/** The point in the middle of a way's list, for its country. */
export function middleOf(coords: number[]): [number, number] {
  const middle = 2 * Math.floor(coords.length / 4);
  return [coords[middle] as number, coords[middle + 1] as number];
}

export function lengthKm(coords: number[]): number {
  let km = 0;
  for (let i = 2; i < coords.length; i += 2) {
    const [x1, y1, x2, y2] = coords.slice(i - 2, i + 2) as [number, number, number, number];
    const x = (x2 - x1) * Math.cos(((y1 + y2) * Math.PI) / 360);
    km += Math.hypot(x, y2 - y1) * 111.2;
  }
  return km;
}

/** What each country has, for the build's log and the docs. */
export class Totals {
  private rows = new Map<string, Record<string, number>>();
  add(country: string | undefined, column: string, amount: number) {
    for (const key of [country ?? "–", "all"]) {
      const row = this.rows.get(key) ?? {};
      row[column] = (row[column] ?? 0) + amount;
      this.rows.set(key, row);
    }
  }
  /**
   * The countries with most of the first columns (`sizes` of them) first. A column with a `share`
   * is printed as percent of that other column.
   */
  print(columns: string[], sizes: number, share: Record<string, string> = {}) {
    console.log(`| country | ${columns.join(" | ")} |`);
    console.log(`|---|${columns.map(() => "---:|").join("")}`);
    const size = (r: Record<string, number>) =>
      columns.slice(0, sizes).reduce((sum, c) => sum + (share[c] ? 0 : (r[c] ?? 0)), 0);
    for (const [country, row] of [...this.rows].sort(([, a], [, b]) => size(b) - size(a))) {
      const cells = columns.map((c) => {
        const of = share[c];
        return of
          ? `${Math.round((100 * (row[c] ?? 0)) / (row[of] || 1))} %`
          : Math.round(row[c] ?? 0);
      });
      console.log(`| ${country} | ${cells.join(" | ")} |`);
    }
  }
}
