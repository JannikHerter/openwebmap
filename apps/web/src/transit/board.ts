import type { Departure, VehicleKind } from "./motis.ts";

// What a stop's board shows of the rows it has. Android: core/api/Board.kt.

/** Rows at first, and how many more each "Show more" brings. */
export const FIRST_ROWS = 12;
export const MORE_ROWS = 24;
/** What is asked for: more than is shown, to know which kinds and lines there are. */
const LOADED_ROWS = 60;
/** MOTIS refuses more than 200, and may add the rest of the last minute to what was asked for. */
const MAX_ROWS = 150;

/** What a board can be filtered by. */
export interface BoardLine {
  vehicle: VehicleKind;
  /** `Departure.service` */
  service: string;
}

const KINDS: VehicleKind[] = ["train", "subway", "tram", "bus", "ferry", "cable", "plane"];

export const isLine = (line: BoardLine, d: BoardLine) =>
  d.vehicle === line.vehicle && d.service === line.service;

/** The lines known so far and those of these rows, by kind and name: S 1, S 2, S 11. */
export function withLines(known: BoardLine[], rows: Departure[]): BoardLine[] {
  const all = [...known];
  for (const { vehicle, service } of rows)
    if (service && !all.some((l) => isLine(l, { vehicle, service })))
      all.push({ vehicle, service });
  if (all.length === known.length) return known;
  return all.sort(
    (a, b) =>
      KINDS.indexOf(a.vehicle) - KINDS.indexOf(b.vehicle) ||
      a.service.localeCompare(b.service, "en", { numeric: true }),
  );
}

export const kindsOf = (lines: BoardLine[]): VehicleKind[] =>
  KINDS.filter((kind) => lines.some((l) => l.vehicle === kind));

export interface BoardFilter {
  /** Epoch ms; none: from now on. */
  time?: number;
  kind?: VehicleKind;
  line?: BoardLine;
}

/**
 * The rows that pass the filter. On a board from now on only those still to come (with a
 * minute's grace: "now"): one that couldn't be asked for again must not show trains that left.
 */
export function boardRows(rows: Departure[], f: BoardFilter, now: number): Departure[] {
  return rows.filter(
    (d) =>
      (f.time !== undefined || d.expected >= now - 60_000) &&
      (!f.kind || d.vehicle === f.kind) &&
      (!f.line || isLine(f.line, d)),
  );
}

/** How many rows to ask for to show `limit`; one line's are few among the others of its kind. */
export const rowsToAsk = (limit: number, { line }: BoardFilter): number =>
  line || limit > LOADED_ROWS ? MAX_ROWS : LOADED_ROWS;

/**
 * The limit after "Show more"; none: there is no more. `asked` is how many rows the answer of
 * `loaded` rows was asked for. The service leaves a train's second listings out of it.
 */
export function nextLimit(
  limit: number,
  shown: number,
  loaded: number,
  asked: number,
): number | undefined {
  if (shown > limit) return limit + MORE_ROWS;
  return asked < MAX_ROWS && loaded * 2 >= asked ? LOADED_ROWS + MORE_ROWS : undefined;
}
