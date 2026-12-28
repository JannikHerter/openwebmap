import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { licenseParts } from "@openwebmap/shared/licenses";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  type Coverage,
  HISTORIC_SOURCES,
  IMAGERY_SOURCES,
  type ImagerySource,
  OVERVIEW_SOURCE,
  publicInfo,
  resolveSources,
  selectSource,
  sourcesInView,
  tileBbox3857,
  tileCenter,
  tileLayers,
  upstreamUrl,
  validTile,
  WORLDCOVER,
} from "../src/imagery.ts";
import { TileCache } from "../src/imagery-cache.ts";
import { SharedWork } from "../src/imagery-queue.ts";
import { decodeJpeg } from "../src/jpeg-decode.ts";
import { RateLimiter } from "../src/limits.ts";
import { decodePng, encodePng, isPng } from "../src/png.ts";
import { ImageCache } from "../src/proxy.ts";
import { createApp, type ImageryDeps } from "../src/server.ts";

const coverage = JSON.parse(
  readFileSync(join(import.meta.dirname, "../src/imagery-coverage.json"), "utf8"),
) as Coverage;
const sources = resolveSources(IMAGERY_SOURCES, coverage);

it("the page the apps link to when they can't say whose photos show credits every publisher", () => {
  const page = readFileSync(
    join(import.meta.dirname, "../../../docs/data-sources/imagery.md"),
    "utf8",
  );
  // | id | Area | Publisher | Service | Licence | Attribution | Resolution |
  const rows = page.split("\n").map((line) => line.split("|").map((cell) => cell.trim()));
  const incomplete = [...sources.map((s) => s.source), WORLDCOVER].filter(({ id, attribution }) => {
    const row = rows.find((cells) => cells[1] === `\`${id}\``);
    return !row?.[3] || !row[5] || !row[6]?.includes(attribution);
  });
  expect(incomplete.map((source) => source.id)).toEqual([]);
  expect(page).toContain("European Union, contains modified Copernicus Sentinel data");
});

/** Tile containing a point. */
function tileAt(lon: number, lat: number, z: number): [number, number, number] {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n);
  return [z, x, y];
}

const pick = (lon: number, lat: number, z = 16) =>
  selectSource(sources, ...tileAt(lon, lat, z))?.id;

describe("tile → source", () => {
  it("picks the publisher of the area", () => {
    expect(pick(4.9, 52.37)).toBe("nl"); // Amsterdam
    expect(pick(6.996, 49.234)).toBe("de-sl"); // Saarbrücken
    expect(pick(6.958, 50.941)).toBe("de-nw"); // Köln
    expect(pick(4.4, 51.22)).toBe("be-vlg"); // Antwerpen
    expect(pick(4.352, 50.846)).toBe("be-vlg"); // Brussels (Flemish mosaic covers it)
    expect(pick(4.87, 50.46)).toBe("be-wal"); // Namur
    expect(pick(6.13, 49.61)).toBe("lu"); // Luxembourg
    expect(pick(11.575, 48.137)).toBe("de-by"); // München
    expect(pick(13.738, 51.05)).toBe("de-sn"); // Dresden
    expect(pick(10.135, 54.323)).toBe("de-sh"); // Kiel
    expect(pick(9.182, 48.776)).toBe("de-bw"); // Stuttgart
    expect(pick(16.372, 48.208)).toBe("at"); // Wien
    expect(pick(11.394, 47.268)).toBe("at"); // Innsbruck
    expect(pick(8.542, 47.377)).toBe("ch"); // Zürich
    expect(pick(6.143, 46.204)).toBe("ch"); // Genève
    expect(pick(9.522, 47.141)).toBe("ch"); // Vaduz: SWISSIMAGE covers Liechtenstein
    expect(pick(2.35, 48.86)).toBe("fr"); // Paris
    expect(pick(8.737, 41.927)).toBe("fr"); // Ajaccio, on Corsica
    expect(pick(7.421, 43.731)).toBe("fr"); // Monaco: on IGN's photos too
    expect(pick(-3.7, 40.4)).toBe("es"); // Madrid
    expect(pick(2.65, 39.57)).toBe("es"); // Palma, on Mallorca
    expect(pick(-9.14, 38.72)).toBe("pt-2025"); // Lisboa
    expect(pick(-6.77, 62.01)).toBe("fo"); // Tórshavn
    expect(pick(9.19, 45.464)).toBe("it-2024"); // Milano
    expect(pick(12.453, 41.903)).toBe("it-2023"); // the Vatican, in Lazio
    expect(pick(16.87, 41.12)).toBe("it-2022"); // Bari
    expect(pick(14.42, 50.088)).toBe("cz"); // Praha
    expect(pick(21.012, 52.23, 18)).toBe("pl"); // Warsaw
    expect(pick(19.94, 50.06, 19)).toBe("pl"); // Kraków
    expect(pick(14.506, 46.051)).toBe("si"); // Ljubljana
    expect(pick(15.645, 46.555, 19)).toBe("si"); // Maribor
    expect(pick(24.745, 59.437)).toBe("ee"); // Tallinn
    expect(pick(11.343, 44.494)).toBe("it-2023"); // Bologna
    expect(pick(16.587, 38.905)).toBe("it-2024"); // Catanzaro
    expect(pick(22.49, 58.25)).toBe("ee"); // Kuressaare, on Saaremaa
  });

  it("uses only the surveyed parts of the new areas", () => {
    expect(pick(12.447, 43.936, 19)).toBe("it-2023"); // San Marino
    expect(pick(-5.353, 36.14, 18)).toBe("es"); // northern Gibraltar
    expect(pick(24.943, 60.17)).toBe("fi-hel-2026");
    expect(pick(24.66, 60.2)).toBe("fi-esp-2024");
    expect(pick(22.267, 60.45)).toBe("fi-tku-2026");
    expect(pick(11.968, 57.706)).toBe("se-gbg-2025");
    expect(pick(-14.01, 65.26)).toBe("is-2025"); // East Fjords
    expect(pick(-16.2, 64.04)).toBe("is-2025"); // separate Öræfi block
    expect(pick(18.693, 45.555)).toBe("hr-2025"); // Osijek
    expect(pick(16.44, 43.51)).toBe("hr-2025"); // Split
    expect(pick(28.196, 45.9)).toBe("md-2021"); // Cahul
    for (const [lon, lat] of [
      [-5.353, 36.125], // southern Gibraltar
      [24.53, 60.16], // south-west of the Espoo survey
      [22.4, 60.45], // inside Turku's WMS bounds, east of its photographs
      [11.62, 57.65], // outside the photographed archipelago
      [-21.9, 64.1], // Reykjavík
      [15.98, 45.81], // Zagreb
      [28.833, 47.02], // Chișinău
    ] as const)
      expect(tileLayers(sources, ...tileAt(lon, lat, 18))).toEqual([]);
  });

  it("credits only the reviewed Norwegian survey and skips its blank edges", () => {
    const [layer] = tileLayers(sources, 16, 34769, 19301);
    if (!layer) throw new Error("Missing Dikeveien");
    const { source } = layer;
    expect(source.id).toBe("no-dik-2026");
    expect(sourcesInView(sources, [10.99, 59.25, 10.99, 59.25], 18)).toEqual([source]);
    expect(
      licenseParts(source.attribution)
        .filter((p) => typeof p !== "string")
        .map((p) => p.url),
    ).toEqual([source.url, source.licenseUrl]);
    expect(tileLayers(sources, 16, 34768, 19299)).toEqual([]); // empty inside the raster
    expect(tileLayers(sources, 17, 69529, 38589)).toEqual([]); // outside the raster (404)
    expect(tileLayers(sources, 19, 34766 * 8, 19302 * 8)).toEqual([]); // empty crop
    expect(tileLayers(sources, 19, 34766 * 8 + 7, 19302 * 8 + 7)).toHaveLength(1);
  });

  it("limits the Icelandic drone tiles to individual survey masks, below newer imagery", () => {
    for (const [x, y, id, raster, date] of [
      [
        58949,
        33515,
        "is-aku-2021",
        "663a45886049ef00013b8428/0/663a45886049ef00013b8429",
        "10–30 Aug 2021, Svarmi",
      ],
      [
        57611,
        34016,
        "is-bud-2022",
        "6633b7da6049ef00013b8249/0/6633b7da6049ef00013b824a",
        "1 Jun 2022",
      ],
      [
        57642,
        33495,
        "is-hol-2022",
        "663421596049ef00013b827a/0/663421596049ef00013b827b",
        "6 Jul 2022",
      ],
    ] as const) {
      const [layer] = tileLayers(sources, 17, x, y);
      if (!layer) throw new Error(id);
      const { source } = layer;
      expect(source.id).toBe(id);
      expect(upstreamUrl(source, 17, x, y)).toBe(
        `https://tiles.openaerialmap.org/${raster}/17/${x}/${y}`,
      );
      const [lon, lat] = tileCenter(17, x, y).map((v) => Number(v.toFixed(2))) as [number, number];
      expect(sourcesInView(sources, [lon, lat, lon, lat], 16)).toEqual([source]);
      expect(source.attribution).toContain(date);
      expect(
        licenseParts(source.attribution)
          .filter((p) => typeof p !== "string")
          .map((p) => p.url),
      ).toEqual([source.url, source.licenseUrl]);
    }
    expect(tileLayers(sources, 12, 1841, 1047)[0]?.transparent).toBe(true);
    expect(tileLayers(sources, 14, 7364, 4194)).toEqual([]); // inside the extent but empty
    expect(tileLayers(sources, 17, 57605, 34016)).toEqual([]); // just west of the raster (404)
    expect(tileLayers(sources, 19, 230465, 136038)).toEqual([]); // inside bbox, outside rotated raster (404)
    expect(tileLayers(sources, 19, 235797, 134215)).toEqual([]); // beyond Akureyri’s curved southern edge
    const overlap = resolveSources(IMAGERY_SOURCES, {
      ...coverage,
      IS: coverage["IS-AKU-2021"] ?? [],
    });
    expect(tileLayers(overlap, 17, 58949, 33515).at(-1)?.source.id).toBe("is-2025");
  });

  it("prefers city states over the state around them", () => {
    expect(pick(13.405, 52.52)).toBe("de-be"); // Berlin, inside Brandenburg's outline
    expect(pick(13.064, 52.396)).toBe("de-bb"); // Potsdam
    expect(pick(8.807, 53.075)).toBe("de-hb"); // Bremen, inside Niedersachsen's outline
    expect(pick(9.993, 53.551)).toBe("de-hh"); // Hamburg, next to Schleswig-Holstein
    expect(pick(9.735, 52.374)).toBe("de-ni"); // Hannover
  });

  it("has no imagery where no open source exists, outside the region or zoomed out", () => {
    expect(pick(-0.12, 51.5)).toBeUndefined(); // London
    expect(pick(1.52, 42.51)).toBeUndefined(); // Andorra, between two that have it
    expect(pick(-16.25, 28.47)).toBeUndefined(); // Tenerife: the overview has no island there
    // the sea off a country's coast, inside its border: no white JPEG
    expect(pick(-1.6, 45.5)).toBeUndefined();
    expect(pick(-9.8, 39.5)).toBeUndefined();
    expect(pick(4.9, 52.37, 5)).toBeUndefined();
    expect(pick(4.9, 52.37, 21)).toBeUndefined();
  });

  it("further out, one Sentinel-2 mosaic across all borders, near the region only", () => {
    for (const z of [6, 8, 11]) {
      expect(pick(4.9, 52.37, z)).toBe("eu-s2"); // Amsterdam
      expect(pick(12.1, 53.9, z)).toBe("eu-s2"); // Mecklenburg-Vorpommern: no DOP that far out
    }
    expect(pick(4.9, 52.37, 12)).toBe("nl");
    expect(pick(5.0, 47.3, 11)).toBe("eu-s2"); // Dijon
    expect(pick(-0.12, 51.5, 8)).toBe("eu-s2"); // London: in the box, without photos of its own
    expect(pick(-21.9, 64.1, 8)).toBe("eu-s2"); // Reykjavík
    expect(pick(25.78, 71.16, 11)).toBe("eu-s2"); // North Cape
    expect(pick(33.38, 35.17, 10)).toBe("eu-s2"); // Nicosia
    expect(pick(32.86, 39.93, 10)).toBe("s2-2021"); // Ankara
    expect(pick(-74, 40.7, 6)).toBeUndefined();
    expect(tileLayers(sources, ...tileAt(33.38, 35.17, 6))[0]?.transparent).toBe(true);
    expect(tileLayers(sources, ...tileAt(10.18, 36.81, 9))[0]?.transparent).toBe(true); // Tunis
    expect(tileLayers(sources, ...tileAt(-21.9, 64.1, 8))[0]?.transparent).toBe(false);
  });

  it("can enable a source that is off by default", () => {
    const more = resolveSources(IMAGERY_SOURCES, coverage, ["sk-2025"]);
    expect(pick(17.11, 48.146)).toBeUndefined(); // Bratislava
    expect(selectSource(more, ...tileAt(17.11, 48.146, 16))?.id).toBe("sk-2025");
    expect(selectSource(more, ...tileAt(21.258, 48.72, 19))?.id).toBe("sk-2025"); // Košice
  });

  it("rejects invalid tiles", () => {
    expect(validTile(3, 8, 0)).toBe(false);
    expect(validTile(3, 7, 7)).toBe(true);
    expect(validTile(1.5, 0, 0)).toBe(false);
    expect(validTile(2, -1, 0)).toBe(false);
  });
});

describe("tile → layers", () => {
  const layers = (lon: number, lat: number, z = 16) =>
    tileLayers(sources, ...tileAt(lon, lat, z)).map(
      (l) => `${l.source.id}${l.transparent ? " (transparent)" : ""}`,
    );

  it("keeps the edges of partial surveys transparent", () => {
    for (const z of [12, 16, 19])
      expect(layers(24.82, 60.17, z)).toEqual([
        "fi-esp-2024 (transparent)",
        "fi-hel-2026 (transparent)",
      ]);
    expect(layers(24.943, 60.17)).toEqual(["fi-hel-2026"]);
    expect(layers(22.104, 60.436, 12)).toEqual(["fi-tku-2026 (transparent)"]);
    expect(layers(11.77, 57.65, 12)).toEqual(["se-gbg-2025 (transparent)"]);
    expect(layers(-5.353, 36.1344, 17)).toEqual(["es (transparent)"]);
  });

  it("uses the dated RGB mosaic under BKG in Türkiye, only at supported overview zooms", () => {
    for (const z of [8, 11]) expect(layers(43.37, 38.5, z)).toEqual(["s2-2021 (transparent)"]);
    for (const z of [7, 12]) expect(layers(43.37, 38.5, z)).toEqual([]);
    expect(layers(32.86, 39.93, 7)).toEqual(["eu-s2 (transparent)"]); // Ankara, no BKG pixels
    expect(layers(27.17, 38.42, 10)).toEqual(["s2-2021 (transparent)", "eu-s2 (transparent)"]);
    const p = new URL(upstreamUrl(WORLDCOVER, 11, 1270, 786)).searchParams;
    expect(p.get("LAYER")).toBe("esa-worldcover-s2rgbnir-10m-2021-v2_tcc");
    expect(p.get("TIME")).toBe("2021-01-01");
    expect(p.get("TILECOL")).toBe("1270");
    expect(p.get("TILEROW")).toBe("786");
    expect(sourcesInView(sources, [27.16, 38.41, 27.18, 38.43], 9)).toEqual([
      OVERVIEW_SOURCE,
      WORLDCOVER,
    ]);
    expect(sourcesInView(sources, [43.34, 38.47, 43.4, 38.52], 14, true)).toEqual([WORLDCOVER]);
    expect(sourcesInView(sources, [43.34, 38.47, 43.4, 38.52], 14)).toEqual([]);
  });

  it("includes WorldCover tiles that reach Armenia or Georgia even from across the border", () => {
    for (const z of [8, 9, 10, 11]) {
      // Both eastern tips lie in tiles centred beyond the served region at z8.
      expect(layers(46.62, 39.23, z)).toEqual(["s2-2021 (transparent)"]);
      expect(layers(46.73, 41.28, z)).toEqual(["s2-2021 (transparent)"]);
      expect(layers(42.73, 43.04, z)).toEqual(["s2-2021 (transparent)"]); // Mestia
      expect(layers(46.5, 40.3, z)).toEqual([]); // between the two eastern tips
    }
    for (const z of [7, 12]) expect(layers(46.34, 39.51, z)).toEqual([]); // Goris
    const view: [number, number, number, number] = [46.33, 39.5, 46.35, 39.52];
    expect(sourcesInView(sources, view, 9)).toEqual([WORLDCOVER]);
    expect(sourcesInView(sources, view, 11)).toEqual([]);
    expect(sourcesInView(sources, view, 11, true)).toEqual([WORLDCOVER]);
  });

  it("inside one publisher's area: its tile as it is", () => {
    expect(layers(9.182, 48.776)).toEqual(["de-bw"]); // Stuttgart
    expect(layers(13.405, 52.52)).toEqual(["de-be"]); // Berlin, inside Brandenburg's outline
    expect(layers(4.9, 52.37, 8)).toEqual(["eu-s2"]); // further out: the overview
    expect(layers(2.35, 48.86)).toEqual(["fr"]); // Paris
    expect(layers(-0.12, 51.5)).toEqual([]); // London
  });

  it("at a border, both publishers' tiles, transparent outside their photos", () => {
    // Ulm (Baden-Württemberg) and Neu-Ulm (Bayern) on the Danube
    for (const z of [12, 14, 16, 19])
      expect(layers(9.99, 48.395, z)).toEqual(["de-by (transparent)", "de-bw (transparent)"]);
    // Berlin's edge: the city state over Brandenburg
    const [lon, lat] = coverage["DE-BE"]?.[0]?.[10] ?? [0, 0];
    expect(layers(lon, lat)).toEqual(["de-bb (transparent)", "de-be (transparent)"]);
  });

  it("at a country's border, both countries' photos", () => {
    expect(layers(7.795, 48.575)).toEqual(["fr (transparent)", "de-bw (transparent)"]); // Kehl
    expect(layers(-1.79, 43.345)).toEqual(["fr (transparent)", "es (transparent)"]); // Irun
    expect(layers(-8.65, 42.05)).toEqual(["es (transparent)", "pt-2025 (transparent)"]); // Tui
    expect(layers(12.19, 50.32, 14)).toContain("cz (transparent)"); // Aš
    // Menton and Ventimiglia
    expect(layers(7.53, 43.785, 14)).toEqual(["fr (transparent)", "it-2022 (transparent)"]);
  });

  it("at the coast and the region's edge, the publisher's photos and the map beside them", () => {
    expect(layers(13.644, 45.55, 12)).toEqual(["si (transparent)"]); // Slovenian coast
    expect(layers(16.42, 54.46, 12)).toEqual(["pl (transparent)"]); // Baltic coast
    expect(layers(16.42, 54.68, 16)).toEqual([]); // offshore
    expect(layers(-1.558, 43.484)).toEqual(["fr (transparent)"]); // Biarritz's beach
    expect(layers(9.9, 44.0)).toEqual([]); // the sea off La Spezia
  });

  it("can't stack JPEG-only publishers: the tile of the centre's, as before", () => {
    // Vaals: the Netherlands (JPEG tiles, white where they have no photos), NRW and Wallonia
    expect(layers(6.02, 50.77, 14)).toEqual(["nl"]);
    // Salzburg and Freilassing on the Salzach: Austria's tile, or Bayern's with the map
    // beside its photos
    expect(layers(13.045, 47.8, 14)).toEqual(["at"]);
    expect(layers(12.977, 47.837, 14)).toEqual(["de-by (transparent)"]);
    expect(layers(9.175, 47.645, 14)).toEqual(["ch"]); // Kreuzlingen, by Konstanz
    expect(layers(9.03, 45.835, 14)).toEqual(["ch"]); // Chiasso, by Como
    expect(layers(11.507, 46.99, 14)).toEqual(["it-2023 (transparent)"]); // the Brenner's south
  });

  it("where regions of two years meet, the newer photos on top", () => {
    // Liguria (2022) and Piemonte (2024), in the Apennines
    expect(layers(8.65, 44.58, 12)).toEqual(["it-2022 (transparent)", "it-2024 (transparent)"]);
    // Toscana (2022) and Lazio (2023)
    expect(layers(11.6815, 42.5812, 14)).toEqual([
      "it-2022 (transparent)",
      "it-2023 (transparent)",
    ]);
  });

  it("where three meet and one is JPEG-only, stacks the other two", () => {
    // Basel's border triangle: Weil am Rhein and Huningue, with Switzerland in the tile
    expect(layers(7.59, 47.595, 13)).toEqual(["fr (transparent)", "de-bw (transparent)"]);
  });

  it("nothing past the photos' zoom or for invalid tiles", () => {
    expect(layers(9.99, 48.395, 20)).toEqual([]);
    expect(tileLayers(sources, 16, 2 ** 16, 0)).toEqual([]);
  });
});

describe("upstream URLs", () => {
  const byId = (id: string) => IMAGERY_SOURCES.find((s) => s.id === id) as ImagerySource;

  it("fills WMTS templates", () => {
    expect(upstreamUrl(byId("nl"), 15, 16830, 10768)).toBe(
      "https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/15/16830/10768.jpeg",
    );
    // basemap.at's REST path has the row before the column
    expect(upstreamUrl(byId("at"), 16, 35749, 22724)).toBe(
      "https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/16/22724/35749.jpeg",
    );
    const vl = new URL(upstreamUrl(byId("be-vlg"), 16, 33568, 21876));
    expect(vl.searchParams.get("TILEMATRIX")).toBe("16");
    expect(vl.searchParams.get("TILEROW")).toBe("21876");
    expect(vl.searchParams.get("TILECOL")).toBe("33568");
  });

  it("builds WMS GetMap requests in Web Mercator", () => {
    const url = new URL(upstreamUrl(byId("de-nw"), 16, 33035, 21880));
    expect(url.origin + url.pathname).toBe("https://www.wms.nrw.de/geobasis/wms_nw_dop");
    const p = url.searchParams;
    expect(p.get("REQUEST")).toBe("GetMap");
    expect(p.get("CRS")).toBe("EPSG:3857");
    expect(p.get("LAYERS")).toBe("nw_dop_rgb");
    expect(p.get("WIDTH")).toBe("256");
    const [minX, minY, maxX, maxY] = (p.get("BBOX") ?? "").split(",").map(Number);
    expect((maxX ?? 0) - (minX ?? 0)).toBeCloseTo(611.5, 0); // z16 tile edge in metres
    expect((maxY ?? 0) - (minY ?? 0)).toBeCloseTo(611.5, 0);
  });

  it("uses only Poland's standard WMTS and its Web Mercator matrix ids", () => {
    const url = new URL(upstreamUrl(byId("pl"), 18, 146372, 86317));
    expect(url.pathname).toBe("/wss/service/PZGIK/ORTO/WMTS/StandardResolution");
    expect(url.searchParams.get("TILEMATRIX")).toBe("EPSG:3857:18");
    expect(url.searchParams.get("TILEROW")).toBe("86317");
    expect(url.searchParams.get("TILECOL")).toBe("146372");
  });

  it("tile geometry", () => {
    expect(tileCenter(0, 0, 0)).toEqual([0, 0]);
    const [minX, , maxX, maxY] = tileBbox3857(1, 1, 0);
    expect(minX).toBe(0);
    expect(maxX).toBeCloseTo(20037508.34, 1);
    expect(maxY).toBeCloseTo(20037508.34, 1);
  });

  it("asks a WMS for a transparent PNG when the tile is stacked", () => {
    const p = new URL(upstreamUrl(byId("de-bw"), 14, 8646, 5684, true)).searchParams;
    expect(p.get("FORMAT")).toBe("image/png");
    expect(p.get("TRANSPARENT")).toBe("TRUE");
    expect(p.get("LAYERS")).toBe("2023,2024,2025");
    // Italy: the row before the column
    expect(upstreamUrl(byId("it-2024"), 12, 2152, 1465)).toMatch(
      /Ortofoto_AgEA_2024\/default\/GoogleMapsCompatible\/12\/1465\/2152$/,
    );
    // a WMTS sends what it has
    expect(upstreamUrl(byId("nl"), 15, 16830, 10768, true)).toBe(
      upstreamUrl(byId("nl"), 15, 16830, 10768),
    );
  });

  it("asks France for the sharper layer close up", () => {
    const layer = (z: number) =>
      new URL(upstreamUrl(byId("fr"), z, 0, 0)).searchParams.get("LAYERS");
    expect(layer(18)).toBe("ORTHOIMAGERY.ORTHOPHOTOS.BDORTHO");
    expect(layer(19)).toBe("ORTHOIMAGERY.ORTHOPHOTOS");
  });

  it("asks the overview for the sea's colour where it has no data", () => {
    const p = new URL(upstreamUrl(OVERVIEW_SOURCE, 7, 66, 41)).searchParams;
    expect(p.get("LAYERS")).toBe("rgb");
    expect(p.get("BGCOLOR")).toBe("0x1C404E");
    expect(p.get("FORMAT")).toBe("image/jpeg");
  });

  it("only ever talks to whitelisted publishers over https", () => {
    for (const s of [...IMAGERY_SOURCES, OVERVIEW_SOURCE, WORLDCOVER]) {
      const url = new URL(upstreamUrl(s, 16, 33035, 21880));
      expect(url.protocol).toBe("https:");
    }
  });
});

describe("attribution in view", () => {
  it("credits both sides of the Helsinki seam and Turku even at the rounded shore", () => {
    const seam = sourcesInView(sources, [24.81, 60.16, 24.83, 60.18], 18);
    expect(seam.map((s) => s.id)).toEqual(["fi-hel-2026", "fi-esp-2024"]);
    // 16/36787/18877 shows part of the survey. Both apps round its view to this point.
    const shore = sourcesInView(sources, [22.08, 60.42, 22.08, 60.42], 15);
    expect(shore.map((s) => s.id)).toEqual(["fi-tku-2026"]);
    for (const [source, survey] of [
      [seam[1], "Espoon ortokartta 2024"],
      [shore[0], "Turun ilmakuva 2026 True ortho"],
    ] as const)
      expect(licenseParts(source?.attribution ?? "").filter((p) => typeof p !== "string")).toEqual([
        { text: survey, url: source?.url },
        { text: "CC BY 4.0", url: source?.licenseUrl },
      ]);
  });

  it("links the Croatian survey and licence in the credit the apps get", () => {
    const [hr] = sourcesInView(sources, [18.68, 45.55, 18.7, 45.56], 16);
    expect(licenseParts(hr?.attribution ?? "").filter((p) => typeof p !== "string")).toEqual([
      { text: "DOF5 2025/26", url: hr?.url },
      { text: "Otvorena dozvola", url: hr?.licenseUrl },
    ]);
  });

  it("lists the publishers visible in a view", () => {
    // Aachen: NRW, Netherlands (Vaals) and Belgium (Wallonia) meet here
    const ids = sourcesInView(sources, [5.95, 50.72, 6.15, 50.82], 13).map((s) => s.id);
    expect(ids).toContain("de-nw");
    expect(ids).toContain("nl");
    expect(ids).toContain("be-wal");
    expect(ids).not.toContain("de-by");
    // a view in Wallonia this close to Flanders: its tiles stack Flanders' photos in
    const [lon, lat] = tileCenter(19, 268522, 176165);
    const d = 0.001;
    expect(
      sourcesInView(sources, [lon - d, lat - d, lon + d, lat + d], 18).map((s) => s.id),
    ).toEqual(["be-vlg", "be-wal"]);
    // a view west of Ulm whose zoom-14 tiles reach across the Danube into Bayern
    expect(sourcesInView(sources, [9.92, 48.34, 9.96, 48.36], 13).map((s) => s.id)).toEqual([
      "de-bw",
      "de-by",
    ]);
    // in Berlin near its edge: Brandenburg's photos are stacked in below (its outline has
    // no hole for Berlin, so no border of its runs there)
    expect(
      sourcesInView(sources, [13.3861, 52.6271, 13.4041, 52.6371], 15).map((s) => s.id),
    ).toEqual(["de-be", "de-bb"]);
    // Berlin centre: Berlin's own imagery, not Brandenburg's
    expect(sourcesInView(sources, [13.38, 52.51, 13.42, 52.53], 15).map((s) => s.id)).toEqual([
      "de-be",
    ]);
  });

  it("lists a country whose islands lie between the samples", () => {
    // the sea off Marseille
    expect(sourcesInView(sources, [5.09, 43.2, 5.33, 43.32], 12).map((s) => s.id)).toEqual(["fr"]);
  });

  it("credits the overview further out, and both where the map may show either", () => {
    // the map's zoom, rounded down: it draws tiles one or two zooms further in
    const ids = (zoom: number) =>
      sourcesInView(sources, [5.95, 50.72, 6.15, 50.82], zoom).map((s) => s.id);
    expect(ids(4)).toEqual([]);
    expect(ids(5)).toEqual(["eu-s2"]);
    expect(ids(9)).toEqual(["eu-s2"]);
    // 10.0–10.99: zoom-11 tiles up to 10.5, zoom-12 tiles (photos) from there
    expect(ids(10)).toEqual(expect.arrayContaining(["eu-s2", "de-nw", "nl"]));
    expect(ids(15)).not.toContain("eu-s2");
    // tilted, overview tiles show towards the horizon at any zoom, photos towards the camera
    // from further out: both named
    const tilted = (zoom: number) =>
      sourcesInView(sources, [5.95, 50.72, 6.15, 50.82], zoom, true).map((s) => s.id);
    expect(tilted(15).at(-1)).toBe("eu-s2");
    expect(tilted(9)).toEqual(expect.arrayContaining(["de-nw", "eu-s2"]));
    // Reykjavík has only the overview, no photos close up.
    expect(sourcesInView(sources, [-22.2, 64, -21.7, 64.3], 14)).toEqual([]);
    expect(sourcesInView(sources, [-22.2, 64, -21.7, 64.3], 7)).toEqual([OVERVIEW_SOURCE]);
    // a phone view west of the box whose tiles reach into it
    expect(sourcesInView(sources, [-29, 63, -26.1, 65], 5)).toEqual([OVERVIEW_SOURCE]);
  });

  it("fills in the year", () => {
    const nrw = IMAGERY_SOURCES.find((s) => s.id === "de-nw") as ImagerySource;
    expect(publicInfo(nrw, 2026).attribution).toBe("Land NRW (2026), dl-de/zero-2-0");
  });
});

describe("tile cache", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-imagery-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const nl = IMAGERY_SOURCES.find((s) => s.id === "nl") as ImagerySource;
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

  function cache(
    fetchImpl: typeof fetch,
    extra: Partial<ConstructorParameters<typeof TileCache>[0]> = {},
  ) {
    return new TileCache({
      dir,
      maxBytes: 1024 * 1024,
      ttlMs: 60_000,
      userAgent: "test",
      concurrency: 2,
      ratePerSecond: 100,
      fetch: fetchImpl,
      ...extra,
    });
  }

  it("fetches once, then serves from disk; sends only our User-Agent", async () => {
    const calls: Array<{ url: string; headers: unknown }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init?.headers });
      return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
    }) as unknown as typeof fetch;
    const c = cache(fake);
    const [a, b] = await Promise.all([c.get(nl, 15, 1, 2), c.get(nl, 15, 1, 2)]);
    expect(a.status).toBe("ok");
    expect(b.status).toBe("ok");
    expect(calls).toHaveLength(1); // concurrent requests share one upstream fetch
    expect(calls[0]?.headers).toEqual({ "user-agent": "test" });
    const again = await c.get(nl, 15, 1, 2);
    expect(again.status === "ok" && again.cached).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("refetches stale tiles but serves the stale copy when the publisher fails", async () => {
    let now = Date.now() + 120_000; // past the TTL of the tile stored above
    const failing = (async () => new Response("down", { status: 500 })) as unknown as typeof fetch;
    const c = cache(failing, { now: () => now });
    const result = await c.get(nl, 15, 1, 2);
    expect(result.status === "ok" && result.cached).toBe(true);
    now += 1;
    expect((await c.get(nl, 15, 9, 9)).status).toBe("error");
  });

  it("trims blank tile edges and clears both backgrounds around Turku's photos", async () => {
    const tile = tileLayers(sources, 12, 2299, 1179)[0];
    if (!tile) throw new Error("missing Turku tile");
    const size = 272;
    const data = new Uint8Array(size * size * 4).fill(255);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size - 1; x++) {
        // White outside the raster, black outside the survey, then photo.
        const i = (y * size + x) * 4;
        data.fill(x < 40 ? 255 : x < 90 ? 0 : 110, i, i + 3);
      }
    const calls: string[] = [];
    const c = cache(async (url) => {
      calls.push(String(url));
      return new Response(encodePng({ width: size, height: size, data }), {
        headers: { "content-type": "image/png" },
      });
    });
    const result = await c.get(tile.source, 12, 2299, 1179, tile.transparent);
    if (result.status !== "ok") throw new Error(result.status);
    const params = new URL(calls[0] ?? "").searchParams;
    expect(params.get("LAYERS")).toBe("Ilmakuva 2026 True ortho");
    expect(params.get("WIDTH")).toBe(String(size));
    const pixels = decodePng(result.tile.body, 256).data;
    expect([0, 60, 81, 84, 255].map((x) => pixels[x * 4 + 3])).toEqual([0, 0, 0, 255, 255]);
    expect(pixels[255 * 4]).toBe(110);
  });

  it("keeps a WMS's transparent tile apart from its JPEG", async () => {
    const bw = IMAGERY_SOURCES.find((s) => s.id === "de-bw") as ImagerySource;
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      const png = url.includes("TRANSPARENT=TRUE");
      return new Response(
        png ? encodePng({ width: 1, height: 1, data: new Uint8Array(4) }) : jpeg,
        {
          headers: { "content-type": png ? "image/png" : "image/jpeg" },
        },
      );
    }) as unknown as typeof fetch;
    const c = cache(fake);
    const opaque = await c.get(bw, 15, 5, 5);
    const clear = await c.get(bw, 15, 5, 5, true);
    expect(opaque.status === "ok" && opaque.tile.contentType).toBe("image/jpeg");
    expect(clear.status === "ok" && clear.tile.contentType).toBe("image/png");
    const again = await c.get(bw, 15, 5, 5, true);
    expect(again.status === "ok" && again.cached && again.tile.contentType).toBe("image/png");
    expect(urls).toHaveLength(2);
  });

  it("keeps Polish WMTS transparency and clears black padding in real border JPEGs", async () => {
    const pl = IMAGERY_SOURCES.find((s) => s.id === "pl") as ImagerySource;
    const png = encodePng({ width: 256, height: 256, data: new Uint8Array(256 * 256 * 4) });
    const border = readFileSync(join(import.meta.dirname, "fixtures/jpeg/border.jpg"));
    const c = cache(
      async (url) =>
        new Response(String(url).includes("TILECOL=2234") ? png : new Uint8Array(border), {
          headers: { "content-type": "image/jpeg" },
        }),
    );
    expect(await c.get(pl, 14, 8854, 5386)).toMatchObject({ tile: { contentType: "image/jpeg" } });
    for (const cached of [false, true]) {
      const coast = await c.get(pl, 12, 2234, 1306, true);
      expect(coast).toMatchObject({ status: "ok", cached, tile: { contentType: "image/png" } });
      const edge = await c.get(pl, 14, 8854, 5386, true);
      expect(edge).toMatchObject({ status: "ok", cached, tile: { contentType: "image/png" } });
      const { data } = decodePng(edge.status === "ok" ? edge.tile.body : jpeg);
      expect(data[3]).toBe(255);
      expect(data[255 * 4 + 3]).toBe(0);
    }
  });

  it("makes the white around a publisher's photos transparent, in a border tile only", async () => {
    const fr = IMAGERY_SOURCES.find((s) => s.id === "fr") as ImagerySource;
    const data = new Uint8Array(256 * 256 * 4).fill(255);
    for (let i = 0; i < 256 * 256; i++) if (i % 256 < 128) data.set([80, 90, 70], i * 4);
    const png = encodePng({ width: 256, height: 256, data });
    const c = cache(
      (async () =>
        new Response(png, { headers: { "content-type": "image/png" } })) as unknown as typeof fetch,
    );
    const border = await c.get(fr, 17, 1, 1, true);
    const image = border.status === "ok" ? decodePng(border.tile.body, 256) : undefined;
    expect(Array.from(image?.data.subarray(0, 4) ?? [])).toEqual([80, 90, 70, 255]);
    expect(image?.data[255 * 4 + 3]).toBe(0);
    const inside = await c.get(fr, 17, 1, 1);
    expect(inside.status === "ok" && inside.tile.body.equals(png)).toBe(true);
  });

  it("deletes the oldest tiles once the disk space they take is over the limit", async () => {
    const own = mkdtempSync(join(dir, "prune-"));
    // 20 tiles of a few bytes, a 4 KB block each, written an hour apart, in two folders
    const start = Date.now() / 1000 - 20 * 3600;
    const file = (i: number) => join(own, i % 2 ? "nl" : "fr", `15-${i}-1.jpg`);
    for (const id of ["nl", "fr"]) mkdirSync(join(own, id));
    for (let i = 0; i < 20; i++) {
      writeFileSync(file(i), jpeg);
      utimesSync(file(i), start + i * 3600, start + i * 3600);
    }
    const left = () => Array.from({ length: 20 }, (_, i) => i).filter((i) => existsSync(file(i)));
    const none = (() => Promise.reject(new Error("no request"))) as unknown as typeof fetch;
    await cache(none, { dir: own, maxBytes: 20 * 4096 }).prune();
    expect(left()).toHaveLength(20);
    await cache(none, { dir: own, maxBytes: 10 * 4096 }).prune();
    expect(left()).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19]); // 90 % of the limit
    // all written in one hour: still only as many as needed
    for (const i of left()) utimesSync(file(i), start, start);
    await cache(none, { dir: own, maxBytes: 5 * 4096 }).prune();
    expect(left()).toHaveLength(4);
  });

  // (stacks several tiles of 256 × 256 pixels: seconds on a busy machine)
  it("doesn't keep a stacked tile made with an outdated part", { timeout: 60_000 }, async () => {
    const by = IMAGERY_SOURCES.find((s) => s.id === "de-by") as ImagerySource;
    const bw = IMAGERY_SOURCES.find((s) => s.id === "de-bw") as ImagerySource;
    const png = encodePng({ width: 256, height: 256, data: new Uint8Array(256 * 256 * 4) });
    let now = Date.now();
    let bwDown = false;
    const c = cache(
      (async (url: string) =>
        bwDown && url.includes("lgl-bw")
          ? new Response("down", { status: 500 })
          : new Response(png, {
              headers: { "content-type": "image/png" },
            })) as unknown as typeof fetch,
      { now: () => now },
    );
    const layers = [
      { source: by, transparent: true },
      { source: bw, transparent: true },
    ];
    expect((await c.get(bw, 17, 7, 7, true)).status).toBe("ok"); // a part, from before
    now += 120_000; // past the TTL
    bwDown = true;
    const old = await c.getStacked(layers, 17, 7, 7);
    expect(old.status === "ok" && old.complete).toBe(false); // the outdated part, not kept
    bwDown = false;
    const fresh = await c.getStacked(layers, 17, 7, 7);
    expect(fresh.status === "ok" && fresh.complete).toBe(true);
    // the stack outdated too, and a publisher down: the old stack, asked for again soon
    now += 120_000;
    bwDown = true;
    const outdated = await c.getStacked(layers, 17, 7, 7);
    expect(outdated.status === "ok" && outdated.complete).toBe(false);
  });

  const italy = (year: number) =>
    IMAGERY_SOURCES.find((s) => s.id === `it-${year}`) as ImagerySource;
  /** A tile whose quarters are red, green, blue and yellow. */
  const photo = readFileSync(join(import.meta.dirname, "fixtures/jpeg/flat-parts.jpg"));
  const image = (body: Uint8Array) =>
    new Response(new Uint8Array(body), {
      headers: { "content-type": isPng(body) ? "image/png" : "image/jpeg" },
    });
  /** Clear but for the left `columns`, which are grey. */
  const strip = (columns: number, side = 256) => {
    const data = new Uint8Array(side * side * 4);
    for (let i = 0; i < side * side; i++)
      if (i % side < columns) data.set([90, 90, 90, 255], i * 4);
    return encodePng({ width: side, height: side, data });
  };

  it("colours a 3D tile once from the same photo as the satellite map", {
    timeout: 60_000,
  }, async () => {
    const fetchPhoto = vi.fn(async () => image(photo));
    const store = cache(fetchPhoto, { dir: mkdtempSync(join(dir, "ground-")) });
    const tiles = createApp({
      userAgent: "test",
      secret: "test",
      publicPrefix: "/api/places",
      images: new ImageCache(dir, 1024, "test"),
      imagery: { sources, tiles: store },
    });
    const url = `/v1/imagery/${tileAt(4.9, 52.37, 17).join("/")}`;
    const ground = () => tiles.request(`${url}?ground=1`);
    const [a, b] = await Promise.all([ground(), ground()]);
    expect(a.headers.get("x-imagery-source")).toBe("nl");
    const bytes = new Uint8Array(await a.arrayBuffer());
    const { data } = decodePng(bytes, 128);
    // The red and green quarters stay distinct even with the smaller palette.
    expect(data[0]).toBeGreaterThan(data[1] as number);
    expect(data[127 * 4 + 1]).toBeGreaterThan(data[127 * 4] as number);
    expect(new Uint8Array(await b.arrayBuffer())).toEqual(bytes);
    const original = await tiles.request(url);
    expect(original.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await original.arrayBuffer())).toEqual(photo);
    const get = vi.spyOn(store, "get");
    expect(new Uint8Array(await (await ground()).arrayBuffer())).toEqual(bytes);
    expect(get).not.toHaveBeenCalled();
    expect(fetchPhoto).toHaveBeenCalledTimes(1);
  });

  it("shares one 10 m mosaic tile outside photo coverage, for ground colour only", {
    timeout: 60_000,
  }, async () => {
    const urls: string[] = [];
    const tiles = cache(
      async (url) => {
        urls.push(String(url));
        return image(strip(256));
      },
      { dir: mkdtempSync(join(dir, "mosaic-")) },
    );
    const app = createApp({
      userAgent: "test",
      secret: "test",
      publicPrefix: "/api/places",
      images: new ImageCache(dir, 1024, "test"),
      imagery: { sources, tiles },
    });
    const [z, x, y] = tileAt(-0.12, 51.5, 17);
    const url = (col: number) => `/v1/imagery/${z}/${col}/${y}`;
    expect((await app.request(url(x))).headers.get("x-imagery-source")).toBe("none");
    for (const col of [x, x ^ 1]) {
      const r = await app.request(`${url(col)}?ground=1`);
      expect(r.headers.get("x-imagery-source")).toBe("eu-s2");
      const { data } = decodePng(new Uint8Array(await r.arrayBuffer()), 16);
      expect(data[0]).toBeGreaterThan(75);
      // Draw the field but never use such a coarse pixel to infer a tree or a roof.
      expect(data[3]).toBeGreaterThan(0);
      expect(data[3]).toBeLessThan(240);
    }
    expect(urls).toEqual([upstreamUrl(OVERVIEW_SOURCE, 14, x >> 3, y >> 3, true)]);
    const credits = await app.request(
      "/v1/imagery/sources?bbox=-0.13,51.48,-0.1,51.52&zoom=14&ground=1",
    );
    expect(await credits.json()).toMatchObject({ sources: [{ id: "eu-s2" }] });
    expect(sourcesInView(sources, [43.34, 38.47, 43.4, 38.52], 14, false, true)).toEqual([
      WORLDCOVER,
    ]);
    expect(
      sourcesInView(sources, [9.17, 48.77, 9.18, 48.78], 14, false, true).map((s) => s.id),
    ).toEqual(["de-bw"]);
    // This border tile draws Austrian colour even if rounding the view
    // places it just outside Austria. Older clients round to the nearest 0.01°.
    expect(tileLayers(sources, 17, 71537, 45729, true)[0]?.source.id).toBe("at");
    expect(
      sourcesInView(sources, [16.48, 47.69, 16.49, 47.69], 14, false, true).map((s) => s.id),
    ).toContain("at");
  });

  it("leaves empty ground clear and keeps the colour at a partial edge", async () => {
    const c = cache(async () => image(strip(1)));
    const r = await c.getStacked([{ source: nl, transparent: true }], 17, 15, 47, undefined, true);
    if (r.status !== "ok") throw new Error(r.status);
    const { data } = decodePng(r.tile.body, 128);
    expect(data[3]).toBe(255);
    expect(data[0]).toBeGreaterThan(75);
    expect(data[7]).toBe(0);
  });

  it("can still colour the ground where the browser alone reads the photo", async () => {
    const progressive = readFileSync(join(import.meta.dirname, "fixtures/jpeg/progressive.jpg"));
    const c = cache(async () => image(progressive));
    const layer = { source: nl, transparent: false };
    const r = await c.getStacked([layer], 15, 24, 48, undefined, true);
    const tile = { contentType: "image/jpeg", body: progressive };
    expect(r).toMatchObject({ status: "ok", drawn: ["nl"], tile });
    // At a border the adjacent country's tile can be fully transparent.
    const neighbour = { source: italy(2024), transparent: true };
    const border = cache(async () => image(strip(0)));
    const both = await border.getStacked([layer, neighbour], 15, 24, 48, undefined, true);
    expect(both).toMatchObject({
      status: "ok",
      complete: true,
      drawn: [neighbour.source.id, "nl"],
      tile,
    });
  });

  it("further in than a publisher goes, cuts its last zoom's tile, asked for once", async () => {
    const urls: string[] = [];
    const c = cache(
      (async (url: string) => {
        urls.push(url);
        return image(photo);
      }) as unknown as typeof fetch,
      { dir: mkdtempSync(join(dir, "zoom-")) },
    );
    const parts = await Promise.all(
      [0, 1, 2, 3].map((i) => c.get(italy(2024), 19, 1000 + (i % 2), 2000 + (i >> 1))),
    );
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/\/18\/1000\/500$/);
    const colours = parts.map((p) => {
      if (p.status !== "ok") return p.status;
      const { width, data } = decodeJpeg(p.tile.body, 256);
      expect(width).toBe(128);
      return Array.from(data.subarray(0, 3)).map((v) => (v > 120 ? 1 : 0));
    });
    expect(colours).toEqual([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 1, 0],
    ]);
  });

  it("crops at z16 and counts CDN and disk age against the same hour", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 28));
    try {
      const urls: string[] = [];
      const tiles = cache(
        async (url) => {
          urls.push(String(url));
          if (urls.length > 1) return new Response(null, { status: 503 });
          const r = image(strip(256));
          r.headers.set("cache-control", "public, max-age=3600");
          r.headers.set("date", new Date(Date.now()).toUTCString());
          r.headers.set("age", "1200");
          return r;
        },
        { ttlMs: 86400000 },
      );
      const api = createApp({
        userAgent: "test",
        secret: "s",
        publicPrefix: "/api/places",
        images: new ImageCache(dir, 1024, "test"),
        imagery: { sources, tiles },
      });
      const path = "/v1/imagery/19/278154/154410";
      const r = await api.request(path);
      expect(r.headers.get("cache-control")).toBe("public, max-age=2400");
      expect(decodePng(Buffer.from(await r.arrayBuffer()), 32).width).toBe(32);
      // The tilted map shares the original but mustn't keep the reduced colours past its expiry.
      const ground = "/v1/imagery/16/34769/19301?ground=1";
      const reduced = await api.request(ground);
      expect(reduced.status).toBe(200);
      expect(reduced.headers.get("cache-control")).toBe("no-store");
      now.mockReturnValue(Date.now() + 2399000);
      expect((await api.request(path)).headers.get("cache-control")).toBe("public, max-age=1");
      expect(urls).toEqual([
        "https://tiles.openaerialmap.org/6a5d4382ac94857a6f4ac8a8/0/6a5d4382ac94857a6f4ac8a9/16/34769/19301",
      ]);
      now.mockReturnValue(Date.now() + 1000);
      expect((await api.request(path)).status).toBe(503); // never fall back to the stale parent
      expect(urls).toHaveLength(2);
      expect((await api.request(ground)).status).toBe(503);
    } finally {
      now.mockRestore();
    }
  });

  it("cuts a transparent tile too", async () => {
    const c = cache((async () => image(strip(192))) as unknown as typeof fetch, {
      dir: mkdtempSync(join(dir, "zoom-png-")),
    });
    const right = await c.get(italy(2024), 19, 1001, 2000, true);
    const { width, data } = decodePng(right.status === "ok" ? right.tile.body : jpeg);
    expect(width).toBe(128);
    expect([data[3], data[63 * 4 + 3], data[64 * 4 + 3]]).toEqual([255, 255, 0]);
  });

  // (stacks several tiles of 256 × 256 pixels: seconds on a busy machine)
  it("stacks photos that come as JPEG where they fill a tile", { timeout: 60_000 }, async () => {
    const answers: Record<string, Buffer> = {};
    const c = cache(
      (async (url: string) => {
        const body = answers[/AgEA_(\d+)/.exec(url)?.[1] ?? "fr"];
        return body ? image(body) : new Response("", { status: 500 });
      }) as unknown as typeof fetch,
      { dir: mkdtempSync(join(dir, "jpeg-")) },
    );
    const fr = IMAGERY_SOURCES.find((s) => s.id === "fr") as ImagerySource;
    const layers = [fr, italy(2022), italy(2024)].map((source) => ({ source, transparent: true }));
    const at = async (z: number, x: number) => {
      const r = await c.getStacked(layers, z, x, 0);
      if (r.status !== "ok") throw new Error(r.status);
      expect(r).toMatchObject({ complete: true, drawn: ["it-2024", "it-2022", "fr"] });
      return r.tile;
    };
    answers.fr = strip(256);
    // the older photo fills the tile, the newer one has nothing there: the JPEG as it came
    answers[2022] = photo;
    answers[2024] = strip(0);
    expect(await at(14, 0)).toEqual({ body: photo, contentType: "image/jpeg" });
    // the newer one covers a part of it
    answers[2024] = strip(100);
    const both = decodePng((await at(14, 1)).body, 256).data;
    expect(Array.from(both.subarray(99 * 4, 100 * 4))).toEqual([90, 90, 90, 255]);
    expect(both[100 * 4]).toBeGreaterThan(180); // the photo's red quarter
    expect(both[255 * 4 + 1]).toBeGreaterThan(180); // … and its green one
    // nobody has photos there
    answers.fr = answers[2022] = answers[2024] = strip(0);
    const empty = decodePng((await at(14, 2)).body);
    expect(empty.data.every((v) => v === 0)).toBe(true);
    // further in than Italy goes, its part is drawn as large as France's tile
    answers.fr = strip(256);
    answers[2022] = strip(64);
    const near = decodePng((await at(19, 6)).body, 256).data;
    expect(near.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
  });

  it("counts the sources of one server as one publisher", async () => {
    let running = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const c = cache(
      (async () => {
        running++;
        await held;
        return image(photo);
      }) as unknown as typeof fetch,
      { dir: mkdtempSync(join(dir, "host-")), concurrency: 2 },
    );
    const all = Promise.all(
      [2022, 2023, 2024].flatMap((year) => [0, 1].map((x) => c.get(italy(year), 14, x, 0))),
    );
    await vi.waitFor(() => expect(running).toBe(2));
    // a request that was allowed would have started with those
    await new Promise((resolve) => setImmediate(resolve));
    expect(running).toBe(2);
    release();
    expect((await all).every((r) => r.status === "ok")).toBe(true);
  });

  it("shares one budget across Iceland’s national service and OpenAerialMap surveys", async () => {
    const group = IMAGERY_SOURCES.filter((s) => s.id.startsWith("is-") || s.id === "no-dik-2026");
    expect(group).toHaveLength(5);
    for (const source of group) expect(source.limits?.ratePerSecond).toBe(4);
    // No waiting or refill. One view can use all three slots, and all five
    // sources together still spend just one burst.
    const national = group.find((s) => s.id === "is-2025");
    if (!national) throw new Error("Missing Icelandic imagery");
    for (const batch of [group, [national, national, national]]) {
      let started = 0;
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const c = cache(
        async () => {
          if (++started === 3) release();
          await held;
          return image(photo);
        },
        {
          dir: mkdtempSync(join(dir, "iceland-")),
          concurrency: 6,
          burst: 3,
          now: () => 0,
          maxWaitMs: 0,
        },
      );
      const results = await Promise.all(
        batch.map((source, x) => c.get(source, 17, x, 0).finally(release)),
      );
      expect(results.filter((r) => r.status === "ok")).toHaveLength(3);
    }
  });

  it("a source that fails doesn't pause the others of its server", async () => {
    const asked: string[] = [];
    const c = cache(
      (async (url: string) => {
        const year = /AgEA_(\d+)/.exec(url)?.[1] ?? "";
        asked.push(year);
        return year === "2022" ? new Response("", { status: 400 }) : image(photo);
      }) as unknown as typeof fetch,
      { dir: mkdtempSync(join(dir, "fails-")) },
    );
    for (let x = 0; x < 7; x++) expect((await c.get(italy(2022), 14, x, 0)).status).toBe("error");
    expect(asked).toHaveLength(5); // then paused
    expect((await c.get(italy(2024), 14, 0, 0)).status).toBe("ok");
    expect(asked).toHaveLength(6);
  });

  it("a source that hangs doesn't hold up the others of its server", {
    timeout: 60_000,
  }, async () => {
    const nl2022 = HISTORIC_SOURCES.find((s) => s.id === "nl-2022") as ImagerySource;
    for (const [hangs, fine] of [
      [italy(2022), italy(2024)],
      [nl2022, nl],
    ] as const) {
      const release: Array<() => void> = [];
      const c = cache(
        (async (url: string) => {
          if (url.includes("2022")) await new Promise<void>((resolve) => release.push(resolve));
          return image(photo);
        }) as unknown as typeof fetch,
        { dir: mkdtempSync(join(dir, "hangs-")), concurrency: 6 },
      );
      const joins = vi.spyOn(SharedWork.prototype, "join");
      const all = Promise.all(Array.from({ length: 10 }, (_, i) => c.get(hangs, 14, i, 0)));
      await vi.waitFor(() => expect(joins).toHaveBeenCalledTimes(10), { timeout: 30_000 });
      expect((await c.get(fine, 14, 0, 0)).status).toBe("ok");
      expect(release).toHaveLength(4);
      joins.mockRestore();
      const answering = setInterval(() => release.splice(0).forEach((answer) => void answer()), 0);
      expect((await all).every((r) => r.status === "ok")).toBe(true);
      clearInterval(answering);
    }
  });

  it("doesn't keep a tile that can't be cut for further in", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const answers = [
      readFileSync(join(import.meta.dirname, "fixtures/jpeg/progressive.jpg")),
      photo,
    ];
    let asked = 0;
    const c = cache((async () => image(answers[asked++] ?? photo)) as unknown as typeof fetch, {
      dir: mkdtempSync(join(dir, "progressive-")),
    });
    // it shows as it is where it needn't be cut
    const first = await c.get(italy(2024), 18, 500, 1000);
    expect(first.status === "ok" && first.tile.body).toEqual(answers[0]);
    expect((await c.get(italy(2024), 19, 1000, 2000)).status).toBe("ok");
    expect(asked).toBe(2);
    const kept = await c.get(italy(2024), 18, 500, 1000);
    expect(kept.status === "ok" && kept.cached && kept.tile.body).toEqual(photo);
    vi.restoreAllMocks();
  });

  it("asks a small publisher for fewer tiles at a time", async () => {
    let running = 0;
    let most = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = (async () => {
      most = Math.max(most, ++running);
      await held;
      running--;
      return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
    }) as unknown as typeof fetch;
    const fo = IMAGERY_SOURCES.find((s) => s.id === "fo") as ImagerySource;
    const c = cache(fake, { dir: mkdtempSync(join(dir, "few-")), concurrency: 6 });
    const all = Promise.all(Array.from({ length: 8 }, (_, i) => c.get(fo, 16, i, 0, true)));
    await vi.waitFor(() => expect(running).toBe(4));
    release();
    expect((await all).every((r) => r.status === "ok")).toBe(true);
    expect(most).toBe(4);
  });

  it("rejects non-image answers (e.g. WMS exception XML)", async () => {
    const xml = (async () =>
      new Response("<ServiceException/>", {
        headers: { "content-type": "text/xml" },
      })) as unknown as typeof fetch;
    expect((await cache(xml).get(nl, 15, 3, 3)).status).toBe("error");
  });

  it("says busy instead of flooding a publisher", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = (async () => {
      await held;
      return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
    }) as unknown as typeof fetch;
    const c = cache(slow, { concurrency: 1, maxWaitMs: 0 });
    const first = c.get(nl, 16, 1, 1);
    const second = c.get(nl, 16, 2, 2);
    try {
      expect((await Promise.race([first, second])).status).toBe("busy");
    } finally {
      release();
    }
    expect((await Promise.all([first, second])).map((r) => r.status).sort()).toEqual([
      "busy",
      "ok",
    ]);
  });
});

describe("imagery HTTP API", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-imagery-api-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const jpeg = Buffer.from([0xff, 0xd8, 0xff]);
  const app = createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    images: new ImageCache(dir, 1024, "test"),
    imagery: {
      sources,
      history: new Map(
        resolveSources(HISTORIC_SOURCES, coverage).map((r) => [Number(r.source.id.slice(3)), r]),
      ),
      tiles: {
        get: async () => ({
          status: "ok",
          cached: false,
          tile: { body: jpeg, contentType: "image/jpeg" },
        }),
        getStacked: async () => ({ status: "error" }),
      },
    },
  });

  it("serves tiles with the source, and an empty tile outside coverage", async () => {
    const [z, x, y] = tileAt(4.9, 52.37, 16);
    const res = await app.request(`/v1/imagery/${z}/${x}/${y}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("x-imagery-source")).toBe("nl");
    const [pz, px, py] = tileAt(-0.12, 51.5, 16); // London
    const outside = await app.request(`/v1/imagery/${pz}/${px}/${py}`);
    expect(outside.status).toBe(200);
    expect(outside.headers.get("x-imagery-source")).toBe("none");
    expect((await app.request("/v1/imagery/16/abc/1")).status).toBe(404);
  });

  it("serves the overview further out, also with a past year picked", async () => {
    const [z, x, y] = tileAt(4.9, 52.37, 8);
    const res = await app.request(`/v1/imagery/${z}/${x}/${y}`);
    expect(res.headers.get("x-imagery-source")).toBe("eu-s2");
    const past = await app.request(`/v1/imagery/history/2018/${z}/${x}/${y}`);
    expect(past.headers.get("x-imagery-source")).toBe("eu-s2");
    // also outside the Netherlands (Berlin)
    const [bz, bx, by] = tileAt(13.4, 52.52, 10);
    const berlin = await app.request(`/v1/imagery/history/2018/${bz}/${bx}/${by}`);
    expect(berlin.headers.get("x-imagery-source")).toBe("eu-s2");
    const van = await app.request("/v1/imagery/history/2018/11/1270/786");
    expect(van.headers.get("x-imagery-source")).toBe("s2-2021");
    const [hz, hx, hy] = tileAt(4.9, 52.37, 14);
    const photo = await app.request(`/v1/imagery/history/2018/${hz}/${hx}/${hy}`);
    expect(photo.headers.get("x-imagery-source")).toBe("nl-2018");
  });

  // (stacks several tiles of 256 × 256 pixels: seconds on a busy machine)
  it("stacks the publishers' tiles at a border into one PNG", { timeout: 60_000 }, async () => {
    // Ulm: Bayern's photos on the left half, Baden-Württemberg's on the right
    const half = (left: boolean, value: number) => {
      const data = new Uint8Array(256 * 256 * 4);
      for (let i = 0; i < 256 * 256; i++)
        if (i % 256 < 128 === left) data.set([value, value, value, 255], i * 4);
      return encodePng({ width: 256, height: 256, data });
    };
    const answers: Record<string, Buffer> = {
      "geoservices.bayern.de": half(true, 10),
      "owsproxy.lgl-bw.de": half(false, 200),
    };
    let down = ""; // a publisher's host that fails
    let clock = Date.now();
    const urls: string[] = [];
    const options = (extra: Partial<ConstructorParameters<typeof TileCache>[0]> = {}) => ({
      dir: mkdtempSync(join(dir, "stacked-")),
      maxBytes: 1024 * 1024 * 1024,
      ttlMs: 60_000,
      userAgent: "test",
      concurrency: 4,
      ratePerSecond: 100,
      now: () => clock,
      ...extra,
      fetch: (async (url: string) => {
        urls.push(url);
        const host = new URL(url).host;
        const body = answers[host];
        if (!body || host === down) return new Response("down", { status: 500 });
        return new Response(body, { headers: { "content-type": "image/png" } });
      }) as unknown as typeof fetch,
    });
    const app = (tiles: TileCache) =>
      createApp({
        userAgent: "test",
        images: new ImageCache(dir, 1024, "test"),
        imagery: { sources, tiles },
      } as never);
    const stacking = app(new TileCache(options()));
    const get = (z: number, x: number, y: number) => stacking.request(`/v1/imagery/${z}/${x}/${y}`);

    const [z, x, y] = tileAt(9.99, 48.395, 16);
    const res = await get(z, x, y);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-imagery-source")).toBe("de-bw,de-by");
    expect(res.headers.get("cache-control")).toBe("public, max-age=604800");
    expect(urls.every((u) => u.includes("FORMAT=image%2Fpng&TRANSPARENT=TRUE"))).toBe(true);
    const img = decodePng(new Uint8Array(await res.arrayBuffer()));
    expect(Array.from(img.data.subarray(0, 4))).toEqual([10, 10, 10, 255]); // top left: Bayern
    expect(Array.from(img.data.subarray(255 * 4, 256 * 4))).toEqual([200, 200, 200, 255]);
    // kept: no publisher asked again
    const fetched = urls.length;
    expect((await get(z, x, y)).headers.get("x-imagery-source")).toBe("de-bw,de-by");
    expect(urls).toHaveLength(fetched);

    const reduced = await stacking.request(`/v1/imagery/${z}/${x}/${y}?ground=1`);
    expect(reduced.headers.get("x-imagery-source")).toBe("de-bw,de-by");
    const colours = decodePng(new Uint8Array(await reduced.arrayBuffer()), 128);
    expect(colours.data[0]).toBeLessThan(25);
    expect(colours.data[127 * 4]).toBeGreaterThan(180);
    expect(urls).toHaveLength(fetched);

    // one publisher down: the other's photos for now, the whole tile again soon
    down = "owsproxy.lgl-bw.de";
    const partial = await get(z, x, y + 1);
    expect(partial.status).toBe(200);
    expect(partial.headers.get("x-imagery-source")).toBe("de-by");
    expect(partial.headers.get("cache-control")).toBe("public, max-age=300");
    // down for a while (paused after 5 failures): still the other's photos, not 503
    for (let i = 0; i < 6; i++) {
      const again = await get(z, x, y + 1);
      expect(again.status).toBe(200);
      expect(again.headers.get("x-imagery-source")).toBe("de-by");
    }
    down = "";
    clock += 61_000; // past the pause
    const whole = await get(z, x, y + 1);
    expect(whole.headers.get("x-imagery-source")).toBe("de-bw,de-by");
    // none there: try again
    down = "geoservices.bayern.de";
    answers["owsproxy.lgl-bw.de"] = Buffer.from("<ServiceException/>");
    expect((await get(z, x, y + 2)).status).toBe(503);
    // a publisher out of requests: try again, as with one publisher
    down = "";
    const busy = app(new TileCache(options({ ratePerSecond: 1, burst: 0, maxWaitMs: 0 })));
    const answer = await busy.request(`/v1/imagery/${z}/${x}/${y + 3}`);
    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("busy");
  });

  it("hears that the client has dropped a tile", { timeout: 60_000 }, async () => {
    // a tile that only ends when its signal aborts
    const started: Array<() => void> = [];
    const aborted: string[] = [];
    const until = (kind: string, signal?: AbortSignal) =>
      new Promise<{ status: "busy" }>((resolve) => {
        signal?.addEventListener("abort", () => {
          aborted.push(kind);
          resolve({ status: "busy" });
        });
        started.shift()?.();
      });
    const tiles: ImageryDeps["tiles"] = {
      get: (source, _z, _x, _y, _transparent, signal) => until(source.id, signal),
      getStacked: (layers, _z, _x, _y, signal) =>
        until(layers.map((l) => l.source.id).join("+"), signal),
    };
    const server = serve({
      fetch: createApp({
        userAgent: "test",
        images: new ImageCache(dir, 1024, "test"),
        imagery: { sources, history: new Map(), tiles },
      } as never).fetch,
      hostname: "127.0.0.1",
      port: 0,
    });
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const drop = async (path: string, tile: [number, number, number]) => {
        const client = new AbortController();
        const asked = new Promise<void>((resolve) => started.push(resolve));
        const answer = fetch(`http://127.0.0.1:${port}/v1/imagery/${path}${tile.join("/")}`, {
          signal: client.signal,
        }).catch(() => undefined);
        await asked;
        client.abort();
        await answer;
      };
      await drop("", tileAt(4.9, 52.37, 16));
      await drop("", tileAt(9.99, 48.395, 16)); // Ulm: two publishers
      await drop("history/2018/", tileAt(4.9, 52.37, 8));
      await vi.waitFor(() => expect(aborted).toHaveLength(3), { timeout: 30_000 });
      expect(aborted.sort()).toEqual(["de-by+de-bw", "eu-s2", "nl"]);
    } finally {
      server.close();
    }
  });

  it("lists sources, all or in view", async () => {
    const all = (await (await app.request("/v1/imagery/sources")).json()) as {
      sources: Array<{ id: string; attribution: string }>;
      minZoom: number;
    };
    expect(all.sources.length).toBe(sources.length + 2);
    expect(all.sources[0]?.id).toBe("eu-s2");
    expect(all.minZoom).toBe(5); // the map's zoom
    const view = (await (
      await app.request("/v1/imagery/sources?bbox=4.85,52.33,4.95,52.4&zoom=14")
    ).json()) as { sources: Array<{ id: string }> };
    expect(view.sources.map((s) => s.id)).toEqual(["nl"]);
    const tilted = (await (
      await app.request("/v1/imagery/sources?bbox=4.85,52.33,4.95,52.4&zoom=14&tilted=1")
    ).json()) as { sources: Array<{ id: string }> };
    expect(tilted.sources.map((s) => s.id)).toEqual(["nl", "eu-s2"]);
  });

  it("still lists the sources for a client that has used up its tiles", async () => {
    const limited = createApp({
      userAgent: "test",
      images: new ImageCache(dir, 1024, "test"),
      imagery: { sources, tiles: { get: async () => ({ status: "error" }) } },
      limits: {
        lookups: new RateLimiter(1, 0.001),
        tiles: new RateLimiter(1, 0.001),
        charging: new RateLimiter(1, 0.001),
      },
    } as never);
    const get = (path: string) =>
      limited.request(path, { headers: { "x-client-ip": "203.0.113.5" } });
    const [z, x, y] = tileAt(6.96, 50.94, 16);
    await get(`/v1/imagery/${z}/${x}/${y}`);
    expect((await get(`/v1/imagery/${z}/${x}/${y}`)).status).toBe(429);
    expect((await get(`/v1/imagery/history/2020/${z}/${x}/${y}`)).status).toBe(429);
    // the credit line for the view (the publishers' licences ask for it)
    const res = await get(`/v1/imagery/sources?bbox=6.95,50.93,6.97,50.95&zoom=16`);
    expect(res.status).toBe(200);
    expect(
      ((await res.json()) as { sources: Array<{ id: string }> }).sources.map((s) => s.id),
    ).toEqual(["de-nw"]);
  });
});
