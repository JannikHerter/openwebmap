import {
  type Bulletin,
  DAY,
  features,
  inside,
  json,
  midnight,
  type Notice,
  noticeId,
  noticeSource,
  string,
} from "./notices.ts";
import { textLines } from "./sites.ts";

function salzburgDay(value: unknown, next = false) {
  return midnight(string(value).split(".").reverse().join("-"), next);
}

export function parseSalzburg(value: unknown): Bulletin {
  const sites = new Map<number, Notice>();
  for (const { p, geometry } of features(value)) {
    const impact = string(p.BEHINDERUNG);
    const id = p.NUMMER;
    if (
      p.STATUS !== "Baustelle aktiv" ||
      !impact ||
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      id <= 0
    )
      continue;
    const coords = geometry.coordinates;
    // The points and lines of a permit repeat the same notice. Prefer the
    // affected street to an intersection. Never join separate streets.
    const line =
      geometry.type === "Point"
        ? [coords]
        : geometry.type === "MultiPoint" && Array.isArray(coords)
          ? coords.slice(0, 1)
          : geometry.type === "LineString"
            ? coords
            : geometry.type === "MultiLineString" && Array.isArray(coords)
              ? coords[0]
              : undefined;
    if (
      !Array.isArray(line) ||
      !line.length ||
      !line.every((pt) => inside(pt, [12.95, 47.72, 13.16, 47.88])) ||
      (sites.get(id)?.line.length ?? 0) >= line.length
    )
      continue;
    sites.set(id, {
      id: String(id),
      line,
      description: textLines(impact, string(p.MASSNAHME)),
      start: salzburgDay(p.BEGINN),
      end: salzburgDay(p.ENDE, true),
    });
  }
  return { notices: [...sites.values()] };
}

export const createSalzburgSource = () =>
  noticeSource(
    {
      id: "salzburg",
      country: "AT",
      name: "Salzburg – Baustellen",
      publisher: "Stadt Salzburg",
      license: "CC BY 3.0 AT · bearbeitet von OpenWebMap",
      homepage: "https://www.data.gv.at/datasets/468dc562-d99c-4ec1-9edd-8fead87c355e",
      pollIntervalS: DAY,
      maxAgeS: 2 * DAY,
    },
    async (ctx) =>
      parseSalzburg(
        await json(
          "https://data.stadt-salzburg.at/geodaten/wfs?service=WFS&version=1.1.0&request=GetFeature&srsName=urn:x-ogc:def:crs:EPSG:4326&outputFormat=application/json&typeName=ogdsbg:baustelle",
          ctx,
        ),
      ),
  );

export function parseZurich(value: unknown): Bulletin {
  const notices: Notice[] = [];
  for (const { p, geometry } of features(value)) {
    const road = string(p.strassenname);
    const impact = string(p.verkehrsfuehrung);
    const ring = Array.isArray(geometry.coordinates) && geometry.coordinates[0];
    if (
      !road ||
      !impact ||
      !["aktiv (Bauzeit)", "zukünftig (Bauzeit in Zukunft)"].includes(string(p.status_baustelle)) ||
      geometry.type !== "Polygon" ||
      !Array.isArray(ring) ||
      ring.length < 4 ||
      !ring.every((pt) => inside(pt, [8.3, 47.1, 9.1, 47.75]))
    )
      continue;
    // Construction area, not road geometry. Use one point on its boundary.
    const at = ring[0];
    if (!at) continue;
    const start = midnight(string(p.datum_baubeginn).split("T")[0] ?? "");
    const end = midnight(string(p.datum_bauende).split("T")[0] ?? "", true);
    notices.push({
      id: noticeId(road, at, start),
      road,
      line: [at],
      start,
      end,
      description: textLines(string(p.gemeindename), impact, string(p.beschreibung)),
    });
  }
  return { notices };
}

export const createZurichSource = () =>
  noticeSource(
    {
      id: "zurich",
      country: "CH",
      name: "Zürich – Baustellen auf Kantonsstrassen",
      publisher: "Tiefbauamt Kanton Zürich",
      license: "OGD – freie Nutzung und Weitergabe",
      homepage: "https://geolion.zh.ch/geodatensatz/1724",
      pollIntervalS: DAY,
      maxAgeS: 2 * DAY,
    },
    async (ctx) =>
      parseZurich(
        await json(
          "https://maps.zh.ch/wfs/TbaBaustellenZHWFS?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=ms:baustellen-detailansicht&COUNT=1000&SRSNAME=EPSG:4326&OUTPUTFORMAT=geojson",
          ctx,
        ),
      ),
  );
