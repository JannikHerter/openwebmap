import { countryAt } from "@openwebmap/shared/countries";
import data from "./delay-curves.json" with { type: "json" };

/**
 * How late vehicles are: measured in Switzerland and for trains in Germany
 * (apps/transit/replay/README.md). MOTIS guesses it elsewhere, as `lateChance` in changes.ts does.
 */

type Kind = "long" | "fast" | "suburban" | "regional" | "tram" | "bus" | "subway";
type Measured = Partial<Record<Kind, { runs: number; curves: number[][] }>>;
const COUNTRIES = data.countries as Record<string, Measured>;

const MOTIS_KIND: Record<Kind, string> = {
  long: "LONG_DISTANCE",
  fast: "REGIONAL_FAST",
  suburban: "SUBURBAN",
  regional: "REGIONAL",
  tram: "TRAM",
  bus: "BUS",
  subway: "SUBWAY",
};
/** Where the measured countries lie, for MOTIS: degrees, and the size of a grid's cell. */
const BOXES: Record<string, { west: number; south: number; east: number; north: number }> = {
  ch: { west: 5.9, south: 45.8, east: 10.6, north: 47.9 },
  de: { west: 5.8, south: 47.2, east: 15.1, north: 55.1 },
};
const STEP = 0.1;

function regionOf(country: string, kinds: Measured) {
  const box = BOXES[country];
  if (!box) throw new Error(`no box for ${country}`);
  const columns = Math.round((box.east - box.west) / STEP);
  const rows = Math.round((box.north - box.south) / STEP);
  let cells = "";
  for (let i = 0; i < rows * columns; i++) {
    const [row, column] = [Math.floor(i / columns), i % columns];
    const middle = [box.west + (column + 0.5) * STEP, box.south + (row + 0.5) * STEP] as const;
    cells += countryAt([...middle]) === country ? "1" : "0";
  }
  return {
    lat: box.south,
    lon: box.west,
    step: STEP,
    columns,
    cells,
    kinds: Object.entries(kinds).map(([kind, m]) => ({ kind: MOTIS_KIND[kind as Kind], ...m })),
  };
}

let forMotis: unknown;

/** The measured delays as MOTIS wants them (`Delays` in motis.strategy.patch). */
export function delaysForMotis(): unknown {
  const { minutes, late, ahead, trouble } = data;
  forMotis ??= {
    minutes,
    late,
    ahead,
    trouble,
    regions: Object.entries(COUNTRIES).map(([country, kinds]) => regionOf(country, kinds)),
  };
  return forMotis;
}
