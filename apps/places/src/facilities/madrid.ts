import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { transverseMercator } from "@openwebmap/shared/projections";
import { csvRows } from "../charging/parse.ts";

const portal = "https://datos.madrid.es";
const license = "https://creativecommons.org/licenses/by/4.0/legalcode.es";

/** The catalogue also contains old editions. The current resource has a stable id
 * but a new filename on each update. Never follow an arbitrary catalogue URL. */
export function madridResource(dataset: string, id: string, format: "JSON" | "CSV") {
  return (body: string) => {
    const { success, result } = JSON.parse(body);
    const matches = result.resources.filter((r: { id: string }) => r.id === id);
    const [file] = matches;
    const prefix = `${portal}/dataset/${dataset}/resource/${id}/download/`;
    if (
      success !== true ||
      result.id !== dataset ||
      result.license_id !== "cc-by" ||
      result.license_url !== license ||
      matches.length !== 1 ||
      file.license_id !== "cc-by" ||
      file.license_url !== license ||
      file.state !== "active" ||
      file.format !== format ||
      typeof file.url !== "string" ||
      !file.url.startsWith(prefix) ||
      !/^[\w.-]+$/.test(file.url.slice(prefix.length)) ||
      !file.url.toLowerCase().endsWith(`.${format.toLowerCase()}`) ||
      !Number.isSafeInteger(file.size) ||
      file.size <= 0 ||
      file.size > 5_000_000 ||
      typeof file.last_modified !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(file.last_modified)
    )
      throw Error("Unexpected Madrid metadata");
    // CKAN gives UTC without the suffix, matching the downloads' Last-Modified.
    const dataAt = Date.parse(`${file.last_modified}Z`);
    if (
      !Number.isFinite(dataAt) ||
      new Date(dataAt).toISOString().slice(0, 19) !== file.last_modified.slice(0, 19)
    )
      throw Error("Invalid Madrid publication date");
    return { url: String(file.url), size: Number(file.size), dataAt };
  };
}

// ETRS89 / UTM zone 30N (EPSG:25830)
const unproject = transverseMercator({ lon0: -3, k0: 0.9996, x0: 500_000, y0: 0 });
const decimal = (x: unknown) =>
  typeof x === "string" && /^-?\d+(?:\.\d+)?$/.test(x) ? Number(x) : NaN;

function point(x: unknown, y: unknown, lon: unknown, lat: unknown) {
  const east = decimal(x),
    north = decimal(y);
  if (!(east > 400_000 && east < 500_000 && north > 4_400_000 && north < 4_500_000)) return;
  const grid = unproject(east, north);
  // Only the water JSON has sites with both geographic fields explicitly null.
  if (lon === null && lat === null) return grid;
  if (typeof lon !== "number" || typeof lat !== "number") return;
  const pos: Position = [lon, lat];
  if (distanceM(pos, grid) <= 10) return pos;
}

export function madridWater(body: string) {
  const rows = JSON.parse(body);
  if (!Array.isArray(rows)) throw Error("Invalid Madrid fountain register");
  return rows.map((p) => ({
    properties: p,
    geometry: {
      type: "Point",
      coordinates: point(p.COORD_GIS_X, p.COORD_GIS_Y, p.LONGITUD, p.LATITUD),
    },
  }));
}

export function madridToilets(body: string) {
  const [header, ...rows] = csvRows(body.trim());
  if (
    header
      ?.slice(0, 13)
      .map((k) => k.trim())
      .join(";") !==
      "CODIGO ASEO;CODIGO J.M.;DISTRITO;VIAL;DIRECCION;NUMERO;ANT/DES/ESQ.;COORD UTM ETRS89 X;COORD UTM ETRS89 Y;FECHA PUESTA EN SERVICIO;LATITUD;LONGITUD;NOMBRE" ||
    header.slice(13).some(Boolean)
  )
    throw Error("Madrid CSV columns changed");
  return rows.map((row) => {
    if (row.length !== header.length || row.slice(13).some(Boolean))
      throw Error("Invalid Madrid CSV row");
    return {
      properties: { code: row[0], detail: row[6], name: row[12], commissioned: row[9] },
      geometry: {
        type: "Point",
        coordinates: point(row[7], row[8], decimal(row[11]), decimal(row[10])),
      },
    };
  });
}
