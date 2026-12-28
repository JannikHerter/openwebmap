import { decodePolyline } from "@openwebmap/shared/polyline";
import data from "./dhmz.json" with { type: "json" };
import { foldName } from "./osm-areas.ts";
import { type Shape, shapeOf } from "./shapes.ts";

// DHMZ's Croatia_MA_regions.pdf, bilingual CAP and Croatia_Sea_Regions.tar.
// A single polygon per region, with the islands cut out. No land records.
const names = {
  HR801: ["Zapadna obala Istre", "West Istrian coast"],
  HR802: ["Kvarner i Kvarnerić", "Kvarner and Kvarneric"],
  HR803: ["Velebitski kanal", "Velebit channel"],
  HR804: ["Sjeverna Dalmacija", "North Dalmatia"],
  HR805: ["Srednja Dalmacija", "Middle Dalmatia"],
  HR806: ["Južna Dalmacija", "South Dalmatia"],
} satisfies Record<keyof typeof data.areas, string[]>;

const shapes = new Map<string, Shape>();
export const seaCode = (id: string) => /^EMMA_ID:HR80[1-6]$/.test(id);

export function seaRegion(ids: string[], name: string): Shape | undefined {
  const [id] = ids;
  if (!id || ids.length !== 1 || !seaCode(id)) return;
  const code = id.slice(-5) as keyof typeof names;
  const folded = foldName(name, {}).replace(/ region$/, "");
  if (!names[code].some((n) => foldName(n, {}) === folded)) return;
  let shape = shapes.get(code);
  if (!shape) {
    shape = shapeOf([data.areas[code].map((r) => Float32Array.from(decodePolyline(r, 5).flat()))]);
    shapes.set(code, shape);
  }
  return shape;
}
