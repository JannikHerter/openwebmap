import { execFileSync } from "node:child_process";
import { join } from "node:path";

// Use the arrays the scripts actually get, including the shared Swiss / Liechtenstein dump.
function array(name: string) {
  return execFileSync(
    "bash",
    [
      "-ec",
      `source "$1"; printf "%s\\n" "\${${name}[@]}"`,
      "bash",
      join(import.meta.dirname, "../regions.sh"),
    ],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n");
}

export const countries = array("COUNTRY_CODES");
export const overture = array("OVERTURE_COUNTRIES");
export const photon = array("PHOTON_COUNTRIES");
export const photonInputs = array("PHOTON_INPUTS");
export const extracts = array("GEOFABRIK_EXTRACTS");
export const osmInputs = array("OSM_INPUTS");
export const relations = array("COUNTRY_RELATIONS");
// Keep the spelling used on the command line as well as the numeric rectangle.
export const tilesBbox = array("TILES_BBOX")[0] ?? "";
export const bounds = tilesBbox.split(",").map(Number);

// A PMTiles v3 header and a short payload. The coverage check reads the header only.
export function archive(payload: string, area = bounds, max = 12, kind = 4, min = 0) {
  const b = Buffer.alloc(127);
  b.write("PMTiles\x03");
  b.writeBigUInt64LE(127n, 56);
  b.writeBigUInt64LE(BigInt(Buffer.byteLength(payload)), 64);
  b[99] = kind;
  b[100] = min;
  b[101] = max;
  b[118] = min;
  for (const [i, value] of area.entries()) b.writeInt32LE(Math.round(value * 1e7), 102 + 4 * i);
  return Buffer.concat([b, Buffer.from(payload)]);
}
