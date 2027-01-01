import type { ImagerySourceInfo } from "@openwebmap/shared";
import { countryRings } from "@openwebmap/shared/countries";

/**
 * Aerial imagery ("Satellite" layer) from open orthophotos and reviewed drone surveys. The browser loads
 * `/v1/imagery/{z}/{x}/{y}` from us; we pick the publisher whose area contains the tile and
 * fetch the tile from its WMTS/WMS/XYZ service (only from the whitelisted services below, so this is
 * not an open proxy). Licences and sources: docs/data-sources/imagery.md.
 */

/*
 * Zooms here are the tiles' (256 px). The map's zoom counts 512 px tiles, so it draws these
 * one zoom further in: tile zoom 12 from map zoom 10.5 (MapLibre rounds). Tilted, it draws
 * tiles of lower zooms towards the horizon.
 */

/**
 * The orthophotos start here (map zoom 10.5–11, as before). Further out the tiles come from
 * Sentinel-2 mosaics: state-sized tiles of 16 state services
 * would show white gaps at every border, and some services draw nothing that far out.
 */
export const ORTHO_MIN_ZOOM = 12;
/** The overview starts here: the web app's layer begins at map zoom 5 (the whole region). */
export const IMAGERY_MIN_ZOOM = 6;
/** DOP20 (20 cm) ≈ z19; the web app overzooms beyond. */
export const IMAGERY_MAX_ZOOM = 19;
export const TILE_SIZE = 256;

type Upstream =
  /**
   * Tile template with {z}/{x}/{y} in Web Mercator (EPSG:3857, GoogleMapsCompatible).
   * "image/jpgpng": a JPEG or PNG, transparent beside the photos after clearing any collar.
   */
  | {
      kind: "wmts";
      template: string;
      /** Keep only public responses fresh for at least this long, net of their age. Never serve stale. */
      maxAgeS?: number;
      contentType: "image/jpeg" | "image/png" | "image/jpgpng";
      /** Padding to clear at borders, even in a JPEG (see WMS below). */
      collar?: "white" | "black";
    }
  /** WMS 1.3.0 GetMap in EPSG:3857; `bgcolor` (0xRRGGBB) fills where the layer has no data. */
  | {
      kind: "wms";
      url: string;
      layers: string;
      format?: "image/jpeg" | "image/png";
      bgcolor?: string;
      /**
       * From this tile zoom on, tiles that wait together are asked for as one image and cut
       * (imagery-cache.ts). Only where such an image was compared with single tiles: as sharp,
       * the photos in the same place, no watermark per image
       * (docs/data-sources/imagery.md#several-tiles-in-one-request).
       */
      blocksFrom?: number;
      /** Other layers from a tile zoom on, where the service has its sharpest photos apart. */
      closeUp?: { from: number; layers: string };
      /**
       * What its transparent PNGs paint around the photos, as a line along their edge (or,
       * France, all over where it has none): the cache makes it transparent (png.ts
       * `clearCollar`), or it would show at the borders and hide the neighbours' photos.
       */
      collar?: "white" | "black" | "both";
      /** Extra pixels around the request, cut off before caching. Only for single PNG tiles. */
      gutter?: number;
    };

export interface ImagerySource extends ImagerySourceInfo {
  /** Coverage: region codes in imagery-coverage.json (ISO 3166-2 / 3166-1). */
  regions: string[];
  upstream: Upstream;
  /**
   * The publisher's last tile zoom, where that is below IMAGERY_MAX_ZOOM. The apps ask for tiles up
   * to there, so further in they get the part of this zoom's tile (imagery-cache.ts).
   */
  maxZoom?: number;
  /** For a small publisher: less than the service asks the others for (config.ts `imagery`). */
  limits?: { concurrency: number; ratePerSecond: number; group?: string };
  /** The survey mask already includes its margin and ends at the server's request bounds. */
  strictCoverage?: boolean;
  /** Off by default, and why (e.g. licence not confirmed); enable with IMAGERY_ENABLE=id,id. */
  disabled?: string;
}

const DL_BY = "https://www.govdata.de/dl-de/by-2-0";
const DL_ZERO = "https://www.govdata.de/dl-de/zero-2-0";
const CC_BY = "https://creativecommons.org/licenses/by/4.0/";

/**
 * Italy's photos (AGEA): a service per year, each with the regions flown in it, as its portal
 * lists them, and transparent elsewhere (docs/data-sources/imagery.md#italy).
 */
const agea = (year: number, record: string, regions: string[]): ImagerySource => ({
  id: `it-${year}`,
  regions: regions.map((code) => (code === "SM" ? code : `IT-${code}`)),
  name: "AGEA (Agenzia per le Erogazioni in Agricoltura)",
  attribution: `Ortofoto ${year}: AGEA (tiled, CC BY 4.0)`,
  license: "CC BY 4.0",
  licenseUrl: CC_BY,
  url: `https://data.europa.eu/data/datasets/${record}`,
  upstream: {
    kind: "wmts",
    // row ({y}) before column
    template: `https://geoportale.agea.gov.it/image/rest/services/AgEA/Ortofoto_AgEA_${year}/ImageServer/WMTS/tile/1.0.0/AgEA_Ortofoto_AgEA_${year}/default/GoogleMapsCompatible/{z}/{y}/{x}`,
    contentType: "image/jpgpng",
  },
  // z19 answers HTTP 400
  maxZoom: 18,
});

// One budget for OpenAerialMap, including Iceland’s other service from the same publisher.
const openAerialLimits = { concurrency: 3, ratePerSecond: 4, group: "tiles.openaerialmap.org" };

// The drone WMS mixes flights. Use only the individual rasters linked by the publisher.
const droneSurvey = (
  id: string,
  town: string,
  flight: string,
  record: string,
  raster: string,
): ImagerySource => ({
  id,
  regions: [id.toUpperCase()],
  name: "Náttúrufræðistofnun",
  attribution: `Drone imagery from Náttúrufræðistofnun – ${town}, ${flight} · Landmælingar Íslands, contributors of Open Imagery Network (tiled, CC BY 4.0)`,
  license: "CC BY 4.0",
  licenseUrl: CC_BY,
  url: `https://gatt.natt.is/geonetwork/srv/api/records/${record}?language=eng`,
  upstream: {
    kind: "wmts",
    template: `https://tiles.openaerialmap.org/${raster}/{z}/{x}/{y}`,
    contentType: "image/jpgpng",
  },
  strictCoverage: true,
  limits: openAerialLimits,
});

/**
 * Checked in this order (the coverage polygons have no holes, so enclosed city states come
 * before the state around them). `{year}` in an attribution is the current year (several
 * publishers ask for the year the data was obtained).
 */
export const IMAGERY_SOURCES: ImagerySource[] = [
  {
    id: "nl",
    regions: ["NL"],
    name: "Beeldmateriaal Nederland / PDOK",
    attribution: "Luchtfoto: Beeldmateriaal Nederland / PDOK (CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://www.pdok.nl/introductie/-/article/pdok-luchtfoto-rgb-open-",
    upstream: {
      kind: "wmts",
      template:
        "https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/{z}/{x}/{y}.jpeg",
      contentType: "image/jpeg",
    },
  },
  {
    id: "be-vlg",
    // the Flemish mosaic also covers the Brussels-Capital Region
    regions: ["BE-VLG", "BE-BRU"],
    name: "Digitaal Vlaanderen",
    attribution: "Bron: Luchtopnamen Digitaal Vlaanderen",
    license: "Modellicentie gratis hergebruik v1.0",
    licenseUrl: "https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0",
    url: "https://www.vlaanderen.be/datavindplaats/catalogus/orthofotomozaiek-middenschalig-winteropnamen-kleur-meest-recent-vlaanderen",
    upstream: {
      kind: "wmts",
      template:
        "https://geo.api.vlaanderen.be/OMWRGBMRVL/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=omwrgbmrvl&STYLE=&FORMAT=image/png&TILEMATRIXSET=GoogleMapsVL&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}",
      contentType: "image/png",
    },
  },
  {
    id: "be-wal",
    regions: ["BE-WAL"],
    name: "Service public de Wallonie (SPW)",
    attribution: "Orthophotos: Service public de Wallonie (SPW) (CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://geoportail.wallonie.be/catalogue/dfc9f3a2-adff-4b7f-ab77-8a890c4cabbb.html",
    upstream: {
      kind: "wms",
      url: "https://geoservices.wallonie.be/arcgis/services/IMAGERIE/ORTHO_LAST/MapServer/WMSServer",
      layers: "0",
      blocksFrom: ORTHO_MIN_ZOOM,
    },
  },
  {
    id: "lu",
    regions: ["LU"],
    name: "Administration du cadastre et de la topographie",
    attribution: "Orthophoto: ACT Luxembourg (CC0)",
    license: "CC0 1.0",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    url: "https://data.public.lu/fr/datasets/orthophoto-officielle-du-grand-duche-de-luxembourg-edition-ete-2025/",
    upstream: {
      kind: "wmts",
      template:
        "https://wmts1.geoportail.lu/opendata/wmts/ortho_latest/GLOBAL_WEBMERCATOR_4_V3/{z}/{x}/{y}.jpeg",
      contentType: "image/jpeg",
    },
  },
  {
    id: "ch",
    // SWISSIMAGE covers Liechtenstein too (basemap.at's tiles there are empty)
    regions: ["CH", "LI"],
    name: "swisstopo",
    // the centres of the 20 largest lakes are satellite images (swisstopo's technical details)
    attribution: "© Data: swisstopo (SWISSIMAGE), includes material © (2016-2018) Planet",
    license: "swisstopo OGD",
    licenseUrl: "https://www.geo.admin.ch/en/general-terms-of-use-fsdi",
    url: "https://www.swisstopo.admin.ch/en/orthoimage-swissimage-10",
    upstream: {
      kind: "wmts",
      template:
        "https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg",
      contentType: "image/jpeg",
    },
  },
  {
    id: "at",
    regions: ["AT"],
    name: "basemap.at",
    attribution: "Datenquelle: basemap.at (CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://basemap.at/en/orthofoto/",
    upstream: {
      kind: "wmts",
      // REST tile path of the capabilities' google3857 matrix set: row ({y}) before column
      template:
        "https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/{z}/{y}/{x}.jpeg",
      contentType: "image/jpeg",
    },
  },
  {
    id: "de-be",
    regions: ["DE-BE"],
    name: "Geoportal Berlin",
    attribution: "Geoportal Berlin / TrueDOP 2024 (dl-de/zero-2-0)",
    license: "dl-de/zero-2-0",
    licenseUrl: DL_ZERO,
    url: "https://gdi.berlin.de/geonetwork/srv/ger/catalog.search#/search?any=truedop",
    upstream: {
      kind: "wms",
      url: "https://gdi.berlin.de/services/wms/truedop_2024",
      layers: "truedop_2024",
    },
  },
  {
    id: "de-hb",
    regions: ["DE-HB"],
    name: "Landesamt GeoInformation Bremen",
    attribution: "Landesamt GeoInformation Bremen (CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://www.geo.bremen.de/",
    upstream: {
      kind: "wms",
      url: "https://geodienste.bremen.de/wms_dop20_2023",
      layers: "DOP20_2023_HB,DOP20_2023_BHV",
      // no blocksFrom: the photos shift by up to 0.5 px in larger images
    },
  },
  {
    id: "de-hh",
    regions: ["DE-HH"],
    name: "Landesbetrieb Geoinformation und Vermessung Hamburg",
    attribution:
      "Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung (LGV); dl-de/by-2-0",
    license: "dl-de/by-2-0",
    licenseUrl: DL_BY,
    url: "https://www.hamburg.de/politik-und-verwaltung/behoerden/behoerde-fuer-stadtentwicklung-und-wohnen/aemter-und-landesbetrieb/landesbetrieb-geoinformation-und-vermessung",
    // The time series of the leaf-off orthophotos (2001–2026). Without TIME the service
    // shows its default, the newest year. Never pin TIME=2023 (leaf-off) or use the leaf-on
    // series' 2022: those years are satellite images under closed licences (Maxar,
    // Pléiades), all others dl-de/by-2-0 (LGV, 2026-12-08; docs/data-sources/imagery.md).
    upstream: {
      kind: "wms",
      url: "https://geodienste.hamburg.de/wms_dop_zeitreihe_unbelaubt",
      layers: "dop_zeitreihe_unbelaubt",
      // no blocksFrom: the photos shift by up to 0.5 px in larger images
    },
  },
  {
    id: "de-nw",
    regions: ["DE-NW"],
    name: "Geobasis NRW",
    attribution: "Land NRW ({year}), dl-de/zero-2-0",
    license: "dl-de/zero-2-0",
    licenseUrl: DL_ZERO,
    url: "https://www.bezreg-koeln.nrw.de/geobasis-nrw/produkte-und-dienste/luftbild-und-satellitenbildinformationen",
    upstream: {
      kind: "wms",
      url: "https://www.wms.nrw.de/geobasis/wms_nw_dop",
      layers: "nw_dop_rgb",
      blocksFrom: ORTHO_MIN_ZOOM,
    },
  },
  {
    id: "de-ni",
    regions: ["DE-NI"],
    name: "LGLN",
    attribution: "LGLN ({year}), CC BY 4.0",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://www.lgln.niedersachsen.de/startseite/geodaten_karten/luftbilder_satellitenbilder/",
    upstream: {
      kind: "wms",
      url: "https://opendata.lgln.niedersachsen.de/doorman/noauth/dop_wms",
      layers: "ni_dop20",
      // no blocksFrom: larger images are 4–8 % softer (z12–15) or 2–9 % sharper (z17)
    },
  },
  {
    id: "de-sh",
    regions: ["DE-SH"],
    name: "LVermGeo Schleswig-Holstein",
    attribution: "© GeoBasis-DE/LVermGeo SH/CC BY 4.0",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://www.schleswig-holstein.de/DE/landesregierung/ministerien-behoerden/LVERMGEOSH/",
    upstream: {
      kind: "wms",
      url: "https://dienste.gdi-sh.de/WMS_SH_DOP20col_OpenGBD",
      layers: "sh_dop20_rgb",
      // further out the photos shift by up to 0.6 px in larger images
      blocksFrom: 15,
    },
  },
  {
    id: "de-mv",
    regions: ["DE-MV"],
    name: "LAiV Mecklenburg-Vorpommern",
    attribution: "© GeoBasis-DE/M-V {year}",
    license: "free use with source note (LAiV M-V)",
    url: "https://www.laiv-mv.de/Geoinformation/Geobasisdaten/Luftbilder-und-Orthophotos/",
    upstream: { kind: "wms", url: "https://www.geodaten-mv.de/dienste/adv_dop", layers: "mv_dop" },
  },
  {
    id: "de-bb",
    // the Brandenburg service also covers Berlin; Berlin's own TrueDOP comes first
    regions: ["DE-BB"],
    name: "LGB Brandenburg",
    attribution: "© GeoBasis-DE/LGB, dl-de/by-2-0",
    license: "dl-de/by-2-0",
    licenseUrl: DL_BY,
    url: "https://geobasis-bb.de/lgb/de/geodaten/luftbilder/",
    upstream: {
      kind: "wms",
      url: "https://isk.geobasis-bb.de/mapproxy/dop20c/service/wms",
      layers: "bebb_dop20c",
      blocksFrom: ORTHO_MIN_ZOOM,
    },
  },
  {
    id: "de-st",
    regions: ["DE-ST"],
    name: "LVermGeo Sachsen-Anhalt",
    attribution: "© GeoBasis-DE / LVermGeo ST, dl-de/by-2-0",
    license: "dl-de/by-2-0",
    licenseUrl: DL_BY,
    url: "https://www.lvermgeo.sachsen-anhalt.de/de/gdp-open-data.html",
    upstream: {
      kind: "wms",
      url: "https://www.geodatenportal.sachsen-anhalt.de/wss/service/ST_LVermGeo_DOP_WMS_OpenData/guest",
      layers: "lsa_lvermgeo_dop20_2",
      blocksFrom: ORTHO_MIN_ZOOM,
    },
  },
  {
    id: "de-sn",
    regions: ["DE-SN"],
    name: "GeoSN",
    attribution: "Quelle: GeoSN, dl-de/by-2-0",
    license: "dl-de/by-2-0",
    licenseUrl: DL_BY,
    url: "https://www.geodaten.sachsen.de/luftbild-produkte-3995.html",
    upstream: {
      kind: "wms",
      url: "https://geodienste.sachsen.de/wms_geosn_dop-rgb/guest",
      layers: "sn_dop_020",
      collar: "white",
      blocksFrom: ORTHO_MIN_ZOOM,
    },
  },
  {
    id: "de-th",
    regions: ["DE-TH"],
    name: "GDI-Th",
    attribution: "© GDI-Th (CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://tlbg.thueringen.de/geobasisdaten/luftbilder-und-orthophotos",
    upstream: {
      kind: "wms",
      url: "https://www.geoproxy.geoportal-th.de/geoproxy/services/DOP",
      layers: "th_dop",
      // no blocksFrom: the photos shift by up to 0.3 px in larger images
    },
  },
  {
    id: "de-he",
    regions: ["DE-HE"],
    name: "HVBG Hessen",
    attribution: "HVBG Hessen (Daten bearbeitet)",
    license: "free use without conditions (§ 18, 24 HVGG)",
    url: "https://gds.hessen.de/",
    upstream: {
      kind: "wms",
      url: "https://www.gds-srv.hessen.de/cgi-bin/lika-services/ogc-free-images.ows",
      layers: "he_dop_rgb",
    },
  },
  {
    id: "de-rp",
    regions: ["DE-RP"],
    name: "LVermGeo Rheinland-Pfalz",
    attribution: "©GeoBasis-DE / LVermGeoRP ({year}), dl-de/by-2-0, www.lvermgeo.rlp.de",
    license: "dl-de/by-2-0",
    licenseUrl: DL_BY,
    url: "https://lvermgeo.rlp.de/geodaten-geoshop/open-data",
    upstream: {
      kind: "wms",
      url: "https://geo4.service24.rlp.de/wms/rp_dop20.fcgi",
      layers: "rp_dop20",
      // no blocksFrom: the photos shift by up to 0.7 px in larger images
    },
  },
  {
    id: "de-sl",
    regions: ["DE-SL"],
    name: "LVGL Saarland",
    attribution: "© GeoBasis DE/LVGL-SL ({year}), DOP 2025 (bearbeitet), dl-de/by-2-0",
    license: "dl-de/by-2-0",
    licenseUrl: DL_BY,
    url: "https://registry.gdi-de.org/id/de.sl/f808a27f-16c5-40a2-bd0d-9ff49fdb0a35",
    upstream: {
      kind: "wms",
      url: "https://geoportal.saarland.de/freewms/dop2025",
      layers: "sl_dop20_rgb",
    },
  },
  {
    id: "de-bw",
    regions: ["DE-BW"],
    name: "LGL Baden-Württemberg",
    attribution: "LGL-BW ({year}) dl-de/by-2-0, www.lgl-bw.de",
    license: "dl-de/by-2-0",
    licenseUrl: DL_BY,
    url: "https://www.lgl-bw.de/Produkte/Open-Data/",
    // LGL's "current DOP" services (WMS_LGL-BW_ATKIS_DOP_20_C, its WMTS, the INSPIRE one)
    // all fail since 2026-12 ("dataset not found in the datastore"). The per-year service
    // still works: each year covers the part of the state flown that year (every area every
    // two years), transparent elsewhere, and WMS draws the last layer on top — so the newest
    // three years together are the current mosaic. Add a year when LGL publishes it.
    upstream: {
      kind: "wms",
      url: "https://owsproxy.lgl-bw.de/owsproxy/ows/WMS_LGL-BW_HIST_DOP_2020-2029",
      layers: "2023,2024,2025",
      // no blocksFrom: the photos shift by up to 1.7 px in larger images
    },
  },
  {
    id: "de-by",
    regions: ["DE-BY"],
    name: "Bayerische Vermessungsverwaltung",
    attribution: "Bayerische Vermessungsverwaltung – www.geodaten.bayern.de (CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://geodaten.bayern.de/opengeodata/OpenDataDetail.html?pn=dop40",
    upstream: {
      kind: "wms",
      url: "https://geoservices.bayern.de/od/wms/dop/v1/dop40",
      layers: "by_dop40c",
      blocksFrom: ORTHO_MIN_ZOOM,
    },
  },
  // The surveys' footprints, including islands (scripts/data/imagery-coverage-wms.py).
  {
    id: "fi-hel-2026",
    regions: ["FI-HEL"],
    name: "Helsingin kaupunki",
    attribution: "© Helsingin kaupunki, kaupunkimittauspalvelut 2026 (tiled, CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://kartta.hel.fi/paikkatietohakemisto/metadata?id=690",
    upstream: {
      kind: "wms",
      url: "https://kartta.hel.fi/ws/geoserver/avoindata/wms",
      layers: "Ortoilmakuva_2026_5cm",
      collar: "black",
    },
    limits: { concurrency: 3, ratePerSecond: 4 },
  },
  // Both Trimble services sometimes leave part of the last row or column blank.
  // Ask for a margin around the tile. Helsinki's newer photos stay on top.
  {
    id: "fi-esp-2024",
    regions: ["FI-ESP"],
    name: "Espoon kaupunki",
    attribution: "© Espoon kaupunki, paikkatieto, Espoon ortokartta 2024 (tiled, CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://www.espoo.fi/fi/paikkatiedon-avoin-data",
    upstream: {
      kind: "wms",
      url: "https://kartat.espoo.fi/teklaogcweb/wms.ashx",
      layers: "Ortokartta_2024",
      collar: "white",
      format: "image/png",
      gutter: 8,
    },
    maxZoom: 18,
    limits: { concurrency: 3, ratePerSecond: 4 },
  },
  {
    id: "fi-tku-2026",
    regions: ["FI-TKU"],
    name: "Turun kaupunki",
    attribution: "© Turun kaupunki, Turun ilmakuva 2026 True ortho (tiled, CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://avoindata.suomi.fi/data/fi/apiset/turun-wms-palvelu",
    upstream: {
      kind: "wms",
      url: "https://turku.asiointi.fi/TeklaOGCWeb/WMS.ashx",
      layers: "Ilmakuva 2026 True ortho",
      // Black inside the raster, white beyond it, sometimes both on a single tile.
      collar: "both",
      format: "image/png",
      gutter: 8,
    },
    limits: { concurrency: 3, ratePerSecond: 4 },
  },
  {
    id: "se-gbg-2025",
    regions: ["SE-GBG"],
    name: "Göteborgs Stad",
    attribution: "Ortofoto 2025, Göteborgs Stad (CC0)",
    license: "CC0",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    url: "https://catalog.goteborg.se/store/6/resource/2689",
    upstream: {
      kind: "wms",
      url: "https://opengeodata.goteborg.se/services/ortofoto/wms/v1",
      layers: "orto_2025",
    },
    maxZoom: 18,
    limits: { concurrency: 3, ratePerSecond: 4 },
  },
  {
    id: "is-2025",
    regions: ["IS"],
    name: "Náttúrufræðistofnun",
    attribution:
      "Náttúrufræðistofnun 2025, Grunnkort – Loftmynd, 17–22 Aug 2025, Kort.gis.is (tiled, CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://gatt.natt.is/geonetwork/srv/api/records/bd0e7245-2f62-4b2a-82c3-3e6e10b7f9ee?language=eng",
    upstream: {
      kind: "wms",
      url: "https://gis.natt.is/mapcache/web-mercator/wms",
      layers: "grunnkort-loftmynd",
      format: "image/png",
    },
    maxZoom: 18,
    limits: openAerialLimits,
  },
  {
    id: "no-dik-2026",
    regions: ["NO-DIK-2026"],
    name: "Johannes Andersen",
    attribution:
      "Dikeveien, 19 Jul 2026 · Johannes Andersen, contributors of Open Imagery Network (resampled, CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://api.openaerialmap.org/meta/6a5d486cac94857a6f4ad028",
    upstream: {
      kind: "wmts",
      template:
        "https://tiles.openaerialmap.org/6a5d4382ac94857a6f4ac8a8/0/6a5d4382ac94857a6f4ac8a9/{z}/{x}/{y}",
      contentType: "image/jpgpng",
      maxAgeS: 3600,
    },
    // The reviewed product is ~1.22 m here. Never request the original 2.74 cm detail.
    maxZoom: 16,
    strictCoverage: true,
    limits: openAerialLimits,
  },
  droneSurvey(
    "is-aku-2021",
    "Akureyri",
    "10–30 Aug 2021, Svarmi",
    "f2fd04a5-e4f6-4a98-802b-b3b9077dde43",
    "663a45886049ef00013b8428/0/663a45886049ef00013b8429",
  ),
  droneSurvey(
    "is-bud-2022",
    "Búðardalur",
    "1 Jun 2022",
    "1f72f031-d911-4514-be4f-43522aa1677d",
    "6633b7da6049ef00013b8249/0/6633b7da6049ef00013b824a",
  ),
  droneSurvey(
    "is-hol-2022",
    "Hólmavík",
    "6 Jul 2022",
    "e0b4e0b0-7a03-4a52-a336-5f562b725210",
    "663421596049ef00013b827a/0/663421596049ef00013b827b",
  ),
  {
    id: "hr-2025",
    regions: ["HR"],
    name: "Državna geodetska uprava",
    attribution: "Državna geodetska uprava, DOF5 2025/26 (prilagođeno, Otvorena dozvola)",
    license: "Otvorena dozvola",
    licenseUrl: "https://data.gov.hr/otvorena-dozvola",
    url: "https://geoportal.dgu.hr/cms/podaci-i-servisi/",
    upstream: {
      kind: "wms",
      url: "https://geoportal.dgu.hr/services/inspire/orthophoto_2025_2026/wms",
      layers: "OI.OrthoimageCoverage",
    },
    limits: { concurrency: 3, ratePerSecond: 4 },
  },
  {
    id: "md-2021",
    regions: ["MD"],
    name: "Agenția Geodezie, Cartografie și Cadastru",
    attribution: "Ortoimagini Sud 2021, AGCC / S.C. Primul Meridian S.R.L. (tiled)",
    license: "No conditions on access and use",
    url: "https://geoportalinds.gov.md/geonetwork/srv/api/records/565c9d43-8d87-4ebc-b885-39fe02e9c384",
    upstream: {
      kind: "wms",
      url: "https://geodata.gov.md/geoserver/ows",
      layers: "orthophoto:2021_ortofoto_moldova_sud",
    },
    limits: { concurrency: 3, ratePerSecond: 4 },
  },
  // Whole countries, their coverage cut at the coast (scripts/data/imagery-coverage-land.ts).
  // None has blocksFrom yet: larger images weren't compared with single tiles.
  {
    id: "cz",
    regions: ["CZ"],
    name: "ČÚZK",
    // the photos' year, not today's (also France's)
    attribution: "Ortofoto: © ČÚZK, 2026 (CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://cuzk.gov.cz/Predpisy/Podminky-poskytovani-prostor-dat-a-sitovych-sluzeb/Podminky-poskytovani-prostorovych-dat-CUZK.aspx",
    upstream: {
      kind: "wms",
      url: "https://ags.cuzk.gov.cz/arcgis1/services/ORTOFOTO/MapServer/WMSServer",
      layers: "0",
    },
  },
  {
    id: "pl",
    regions: ["PL"],
    name: "Główny Urząd Geodezji i Kartografii (GUGiK)",
    attribution: "Ortofotomapa: Główny Urząd Geodezji i Kartografii (GUGiK), {year} (tiled)",
    license: "Regulamin Geoportalu § 3",
    licenseUrl: "https://www.geoportal.gov.pl/pl/o-geoportalu/regulamin/",
    url: "https://www.geoportal.gov.pl/pl/dane/ortofotomapa-orto/",
    upstream: {
      kind: "wmts",
      // Only this service. The standard WMS and high-resolution WMTS exclude harvesting.
      template:
        "https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMTS/StandardResolution?SERVICE=WMTS&VERSION=1.0.0&REQUEST=GetTile&LAYER=ORTOFOTOMAPA&STYLE=default&FORMAT=image/jpeg&TILEMATRIXSET=EPSG:3857&TILEMATRIX=EPSG:3857:{z}&TILEROW={y}&TILECOL={x}",
      contentType: "image/jpgpng",
      collar: "black",
    },
    limits: { concurrency: 3, ratePerSecond: 4 },
  },
  {
    id: "sk-2025",
    regions: ["SK"],
    name: "GKÚ Bratislava, NLC",
    attribution: "Ortofotomozaika SR © GKÚ Bratislava, NLC (2023–2025, tiled, CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://www.gku.sk/gku/produkty-sluzby/zbgis/wms.html",
    disabled: "7 of 14 tile requests timed out (2026-12-28)",
    limits: { concurrency: 3, ratePerSecond: 4 },
    upstream: {
      kind: "wms",
      url: "https://zbgisws.skgeodesy.sk/zbgis_ortofoto_wms/service.svc/get",
      layers: "1",
    },
  },
  {
    id: "si",
    regions: ["SI"],
    name: "Geodetska uprava Republike Slovenije",
    attribution:
      "Surveying and Mapping Authority of the Republic of Slovenia, orthophoto 2023–2025 (tiled, CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://www.e-prostor.gov.si/podrocja/drzavni-topografski-sistem/daljinsko-zaznavanje/",
    limits: { concurrency: 3, ratePerSecond: 4 },
    upstream: {
      kind: "wms",
      url: "https://ipi.eprostor.gov.si/wms-si-gurs-dts/wms",
      layers: "SI.GURS.ZPDZ:DOF025_3857",
      collar: "white",
    },
  },
  {
    id: "ee",
    regions: ["EE"],
    name: "Maa- ja Ruumiamet",
    attribution:
      "Orthophoto {year}, Republic of Estonia Land and Spatial Development Board (Estonian open data licence)",
    license: "Estonian open data licence",
    licenseUrl: "https://geoportaal.maaruum.ee/opendata-licence",
    url: "https://geoportaal.maaruum.ee/eng/Spatial-Data/Orthophotos-p309.html",
    upstream: {
      kind: "wms",
      url: "https://inspire.geoportaal.ee/geoserver/OI_ortofoto/wms",
      layers: "OI.OrthoimageCoverage",
    },
  },
  {
    id: "fo",
    regions: ["FO"],
    name: "Umhvørvisstovan (Faroese Environment Agency)",
    // the source line its terms prescribe: agency, dataset, that it is the web service, and a
    // link to the terms (packages/shared/src/licenses.ts)
    attribution:
      "Data from the Faroese Environment Agency, Umhvørvisstovan: Myndakort, webservice (Føroyakort terms)",
    license: "Føroyakort terms",
    licenseUrl: "https://www.foroyakort.fo/um-foeroyakort/terms-and-conditions-in-english",
    url: "https://www.foroyakort.fo/um-foeroyakort/terms-and-conditions-in-english",
    upstream: {
      kind: "wms",
      // its capabilities don't list EPSG:3857, but it answers in it
      url: "https://gis.us.fo/arcgis/services/myndakort/myndakort_fotm/MapServer/WMSServer",
      // the photos; 2 and 3 draw outlines of the flights over them
      layers: "1",
    },
    // a small agency's server, which draws each tile (0.4-0.8 s)
    limits: { concurrency: 4, ratePerSecond: 5 },
  },
  // Italy ends a little beyond its border, but by Menton a few kilometres: over France's there.
  // Piemonte, Valle d'Aosta, Lombardia, Veneto, Molise, Calabria
  agea(2024, "agea-oi-ortoimmagini-m006", ["21", "23", "25", "34", "67", "78"]),
  // Trentino-Alto Adige, Friuli-Venezia Giulia, Emilia-Romagna, Umbria, Lazio (with the Vatican),
  // Campania, Basilicata and San Marino
  agea(2023, "agea-oi-ortoimmagini-m005", ["32", "36", "45", "55", "62", "72", "77", "SM"]),
  // Liguria, Toscana, Marche, Abruzzo, Puglia, Sicilia, Sardegna
  agea(2022, "agea-oi-ortoimmagini-m004", ["42", "52", "57", "65", "75", "82", "88"]),
  // The photos of the next three go on beyond the border to the end of their sheets, so they
  // lie below their neighbours' that are cut at it; the newest first.
  {
    // the year in the id gives new photos a cache folder of their own: the old ones never show
    id: "pt-2025",
    regions: ["PT"],
    name: "Direção-Geral do Território",
    attribution: "Fonte: Direção-Geral do Território (DGT), Ortofotos 2025 (CC BY 4.0)",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://dados.gov.pt/datasets/ortofotos-25-cm-portugal-continental-2025",
    upstream: {
      kind: "wms",
      url: "https://geo.dgterritorio.gov.pt/wms/ortos2025",
      layers: "Ortos2025-RGB",
    },
  },
  {
    id: "es",
    regions: ["ES", "GI"],
    name: "Instituto Geográfico Nacional (PNOA)",
    attribution: "Obra derivada de PNOA MA (consulta {year}) CC BY 4.0 scne.es",
    license: "CC BY 4.0",
    licenseUrl: CC_BY,
    url: "https://www.ign.es/resources/licencia/Condiciones_licenciaUso_IGN.pdf",
    upstream: {
      kind: "wms",
      url: "https://www.ign.es/wms-inspire/pnoa-ma",
      layers: "OI.OrthoimageCoverage",
      collar: "black",
    },
  },
  {
    id: "fr",
    regions: ["FR", "MC"],
    name: "IGN France",
    attribution: "BD ORTHO® © IGN 2026 (Licence Ouverte 2.0)",
    license: "Licence Ouverte 2.0",
    licenseUrl:
      "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf",
    url: "https://cartes.gouv.fr/rechercher-une-donnee/dataset/IGNF_BD-ORTHO",
    upstream: {
      kind: "wms",
      url: "https://data.geopf.fr/wms-r/wms",
      // the other layer has satellite images and a painted sea abroad at z12, this one is
      // blurry at z19
      layers: "ORTHOIMAGERY.ORTHOPHOTOS.BDORTHO",
      closeUp: { from: 19, layers: "ORTHOIMAGERY.ORTHOPHOTOS" },
      collar: "white",
    },
  },
];

// One 10 m mosaic tile supplies up to 64 nearby ground tiles in the tilted map.
export const MOSAIC_MAX_ZOOM = 14;

/**
 * BKG's cloud-free Sentinel-2 mosaic of Europe (10 m), one seamless
 * image across the borders. Copernicus data, free with the source note (BKG terms of use).
 */
export const OVERVIEW_SOURCE: ImagerySource = {
  id: "eu-s2",
  maxZoom: MOSAIC_MAX_ZOOM,
  regions: [],
  name: "BKG Sen2Europe (Copernicus Sentinel-2)",
  attribution: "European Union, contains modified Copernicus Sentinel data ({year})",
  license: "Copernicus Sentinel data legal notice (free use with source note)",
  licenseUrl:
    "https://sgx.geodatenzentrum.de/web_public/gdz/lizenz/deu/sentinel_data_legal_notice_deu.pdf",
  url: "https://gdz.bkg.bund.de/index.php/default/wms-europamosaik-aus-sentinel-2-daten-wms-sen2europe.html",
  upstream: {
    kind: "wms",
    url: "https://sgx.geodatenzentrum.de/wms_sen2europe",
    layers: "rgb",
    // the open sea beyond the mosaic: the colour of its own sea at the edge, not white
    bgcolor: "0x1C404E",
  },
};

/** The true-colour composite, not WorldCover's land-cover classification. */
export const WORLDCOVER: ImagerySource = {
  id: "s2-2021",
  maxZoom: MOSAIC_MAX_ZOOM,
  regions: [],
  name: "ESA WorldCover (Sentinel-2)",
  attribution:
    "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium (tiled, CC BY 4.0)",
  license: "CC BY 4.0",
  licenseUrl: CC_BY,
  url: "https://esa-worldcover.org/en/data-access",
  upstream: {
    kind: "wmts",
    template:
      "https://wmts.terrascope.be/?SERVICE=WMTS&VERSION=1.0.0&REQUEST=GetTile&LAYER=esa-worldcover-s2rgbnir-10m-2021-v2_tcc&STYLE=default&TIME=2021-01-01&TILEMATRIXSET=EPSG:3857&TILEMATRIX={z}&TILECOL={x}&TILEROW={y}&FORMAT=image%2Fpng",
    contentType: "image/png",
  },
  limits: { concurrency: 3, ratePerSecond: 4 },
};

/** Terrascope's Web Mercator matrix starts here. */
const WORLDCOVER_MIN_ZOOM = 8;

const caucasus = ["am", "ge"].flatMap(countryRings).map(indexRing);

function inWorldCover(box: Box): boolean {
  const [w, s, e, n] = box;
  // Keep the existing Türkiye footprint. Farther east and north, ask only for tiles
  // touching Armenia or Georgia, including those centred across the border.
  return (
    (e >= 26 && w <= 45 && n >= 35.8 && s <= 42.2) || caucasus.some((ring) => touchesBox(ring, box))
  );
}

// --- geometry ------------------------------------------------------------------------------

export type Ring = Array<[number, number]>;
export type Coverage = Record<string, Ring[]>;

interface IndexedRing {
  ring: Ring;
  bbox: [number, number, number, number];
}

/** A source with its coverage rings resolved (and their bounding boxes for speed). */
export interface ResolvedSource {
  source: ImagerySource;
  rings: IndexedRing[];
}

export function resolveSources(
  sources: ImagerySource[],
  coverage: Coverage,
  enable: string[] = [],
): ResolvedSource[] {
  return sources
    .filter((s) => !s.disabled || enable.includes(s.id))
    .map((source) => ({
      source,
      rings: source.regions.flatMap((code) => {
        const rings = coverage[code];
        if (!rings) throw new Error(`imagery source ${source.id}: no coverage for ${code}`);
        return rings.map(indexRing);
      }),
    }));
}

function indexRing(ring: Ring): IndexedRing {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    b[0] = Math.min(b[0], x);
    b[1] = Math.min(b[1], y);
    b[2] = Math.max(b[2], x);
    b[3] = Math.max(b[3], y);
  }
  return { ring, bbox: b };
}

function inRing([x, y]: [number, number], ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (!a || !b) continue;
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside;
}

function covers(s: ResolvedSource, p: [number, number]): boolean {
  return s.rings.some(
    ({ ring, bbox }) =>
      p[0] >= bbox[0] && p[0] <= bbox[2] && p[1] >= bbox[1] && p[1] <= bbox[3] && inRing(p, ring),
  );
}

// --- tiles ---------------------------------------------------------------------------------

const EARTH = 20037508.342789244;

export function validTile(z: number, x: number, y: number): boolean {
  return (
    Number.isInteger(z) &&
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    z >= 0 &&
    z <= 22 &&
    x >= 0 &&
    y >= 0 &&
    x < 2 ** z &&
    y < 2 ** z
  );
}

/** Longitude/latitude of the tile's centre. */
export function tileCenter(z: number, x: number, y: number): [number, number] {
  const n = 2 ** z;
  const lon = ((x + 0.5) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI;
  return [lon, lat];
}

/** Bounds of a tile (or of `cols` × `rows` from it on) in EPSG:3857 metres: [minX, minY, maxX, maxY]. */
export function tileBbox3857(
  z: number,
  x: number,
  y: number,
  cols = 1,
  rows = 1,
): [number, number, number, number] {
  const size = (2 * EARTH) / 2 ** z;
  return [
    -EARTH + x * size,
    EARTH - (y + rows) * size,
    -EARTH + (x + cols) * size,
    EARTH - y * size,
  ];
}

/**
 * Sen2Europe covers much more than the countries that publish orthophotos. Bound requests
 * to the part we serve, including Iceland and the far north. The mosaic ends by the Aegean
 * with a separate patch for Cyprus (docs/data-sources/imagery.md).
 */
function inOverview([w, s, e, n]: Box): boolean {
  return (e >= -26 && w <= 32 && n >= 33 && s <= 72) || (e >= 32 && w <= 35 && n >= 34 && s <= 36);
}

/** Tile bounds in degrees: [west, south, east, north]. */
function tileBounds(z: number, x: number, y: number): [number, number, number, number] {
  const n = 2 ** z;
  const lat = (row: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / n))) * 180) / Math.PI;
  return [(x / n) * 360 - 180, lat(y + 1), ((x + 1) / n) * 360 - 180, lat(y)];
}

/**
 * The source for a tile: the first one whose area contains the tile's centre; further out
 * than the orthophotos, the topmost Sentinel-2 mosaic.
 */
export function selectSource(
  sources: ResolvedSource[],
  z: number,
  x: number,
  y: number,
): ImagerySource | undefined {
  if (z < IMAGERY_MIN_ZOOM || z > IMAGERY_MAX_ZOOM || !validTile(z, x, y)) return undefined;
  if (z < ORTHO_MIN_ZOOM) return overviewLayers(z, x, y).at(-1)?.source;
  const center = tileCenter(z, x, y);
  return sources.find((s) => covers(s, center))?.source;
}

/** Whether a source can send tiles that are transparent where it has no photos. */
export function canBeTransparent(source: ImagerySource): boolean {
  return source.upstream.kind === "wms" || source.upstream.contentType !== "image/jpeg";
}

/** A source drawn into a tile; `transparent`: fetched as a PNG transparent outside its photos. */
export interface TileLayer {
  source: ImagerySource;
  transparent: boolean;
}

/** Bottom first. Keep BKG wherever it has pixels, including on tiles that straddle the mosaics. */
function overviewLayers(z: number, x: number, y: number): TileLayer[] {
  const box = tileBounds(z, x, y);
  const layers: TileLayer[] = [];
  if (z >= WORLDCOVER_MIN_ZOOM && inWorldCover(box))
    layers.push({ source: WORLDCOVER, transparent: true });
  if (inOverview(box)) {
    // At Mediterranean edges a JPEG would paint uncovered land the colour of the sea.
    const [, south, east] = box;
    layers.push({ source: OVERVIEW_SOURCE, transparent: south < 38 || (east > 25 && south < 43) });
  }
  return layers;
}

/**
 * How far beyond a tile we look for other publishers (degrees of latitude, ~550 m): the
 * coverage outlines are simplified by ~300 m, so a border can be that far from where they
 * draw it.
 */
const BORDER_MARGIN_DEG = 0.005;

/**
 * The layers of a tile, bottom first. Inside one publisher's area: that publisher, as
 * before. At a border, every publisher whose area (plus BORDER_MARGIN_DEG) touches the tile,
 * each transparent outside its photos, so they are stacked into one tile and their photos
 * meet at the border; at the region's edge the map shows beside them instead of white (also
 * where the tile's centre is outside every area). A city state is drawn over the state
 * around it, as in IMAGERY_SOURCES' order. Sources that only send JPEG (nl, lu, ch, at: a WMTS
 * of JPEG tiles, white where they have no photos) can't be stacked: a tile whose centre is
 * theirs is theirs alone; any other tile that touches them leaves them out, and the map shows
 * in their part.
 */
export function tileLayers(
  sources: ResolvedSource[],
  z: number,
  x: number,
  y: number,
  ground = false,
): TileLayer[] {
  if (z < IMAGERY_MIN_ZOOM || z > IMAGERY_MAX_ZOOM || !validTile(z, x, y)) return [];
  if (z < ORTHO_MIN_ZOOM) return overviewLayers(z, x, y);
  const centre = selectSource(sources, z, x, y);
  const bounds = tileBounds(z, x, y);
  const [w, s, e, n] = bounds;
  const mLat = BORDER_MARGIN_DEG;
  const mLon = BORDER_MARGIN_DEG / Math.cos((((s + n) / 2) * Math.PI) / 180);
  const box: Box = [w - mLon, s - mLat, e + mLon, n + mLat];
  const touching: ResolvedSource[] = [];
  let inside = false;
  for (const src of sources) {
    const area = src.source.strictCoverage ? bounds : box;
    if (!src.rings.some((r) => touchesBox(r, area))) continue;
    touching.push(src);
    // nothing below a source that has the whole tile (a city state's surroundings)
    if (src.rings.some((r) => containsBox(r, area))) {
      inside = touching.length === 1;
      break;
    }
  }
  if (centre && (inside || !canBeTransparent(centre)))
    return [{ source: centre, transparent: false }];
  const edges = touching
    .map((r) => r.source)
    .filter(canBeTransparent)
    .reverse()
    .map((source) => ({ source, transparent: true }));
  if (!ground || edges.length) return edges;
  // Where no publisher has photos, still give the ground its local colour.
  // Request PNG even inland so we can crop the parent tile losslessly.
  return overviewLayers(z, x, y).map(({ source }) => ({ source, transparent: true }));
}

type Box = [number, number, number, number];

/** Whether a ring's area overlaps a box. */
function touchesBox({ ring, bbox: b }: IndexedRing, box: Box): boolean {
  if (b[0] > box[2] || b[2] < box[0] || b[1] > box[3] || b[3] < box[1]) return false;
  return crossesBox(ring, box) || inRing([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], ring);
}

/** Whether a box lies wholly inside a ring. */
function containsBox({ ring, bbox: b }: IndexedRing, box: Box): boolean {
  if (b[0] > box[0] || b[2] < box[2] || b[1] > box[1] || b[3] < box[3]) return false;
  return !crossesBox(ring, box) && inRing([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], ring);
}

/** Whether any edge of a ring passes through a box (Liang–Barsky clipping). */
function crossesBox(ring: Ring, [w, s, e, n]: Box): boolean {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j];
    const b = ring[i];
    if (a && b && segmentInBox(a, b, w, s, e, n)) return true;
  }
  return false;
}

function segmentInBox(
  a: [number, number],
  b: [number, number],
  w: number,
  s: number,
  e: number,
  n: number,
): boolean {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const edges: Array<[number, number]> = [
    [-dx, a[0] - w],
    [dx, e - a[0]],
    [-dy, a[1] - s],
    [dy, n - a[1]],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
  }
  return true;
}

/**
 * Upstream URL of a tile. Only built from our own source list (no user input but z/x/y).
 * `transparent` asks a WMS for a PNG that is transparent where it has no photos (every
 * WMS here does that, but see `collar`), instead of a JPEG filled with white there. A WMS can
 * send `cols` × `rows` tiles as one image, from this tile on to the right and down.
 */
export function upstreamUrl(
  source: ImagerySource,
  z: number,
  x: number,
  y: number,
  transparent = false,
  cols = 1,
  rows = 1,
): string {
  const up = source.upstream;
  if (up.kind === "wmts") {
    return up.template
      .replace("{z}", String(z))
      .replace("{x}", String(x))
      .replace("{y}", String(y));
  }
  const gutter = up.gutter ?? 0;
  const pad = gutter / TILE_SIZE;
  const bbox = tileBbox3857(z, x - pad, y - pad, cols + 2 * pad, rows + 2 * pad)
    .map((v) => v.toFixed(2))
    .join(",");
  const params = new URLSearchParams({
    SERVICE: "WMS",
    VERSION: "1.3.0",
    REQUEST: "GetMap",
    LAYERS: up.closeUp && z >= up.closeUp.from ? up.closeUp.layers : up.layers,
    STYLES: "",
    CRS: "EPSG:3857",
    BBOX: bbox,
    WIDTH: String(TILE_SIZE * cols + 2 * gutter),
    HEIGHT: String(TILE_SIZE * rows + 2 * gutter),
    ...(transparent
      ? { FORMAT: "image/png", TRANSPARENT: "TRUE" }
      : {
          FORMAT: up.format ?? "image/jpeg",
          ...(up.bgcolor ? { BGCOLOR: up.bgcolor } : {}),
        }),
  });
  return `${up.url}?${params}`;
}

/** The attribution/licence info we publish for a source. */
export function publicInfo(source: ImagerySource, year: number): ImagerySourceInfo {
  return {
    id: source.id,
    name: source.name,
    attribution: source.attribution.replace("{year}", String(year)),
    license: source.license,
    ...(source.licenseUrl ? { licenseUrl: source.licenseUrl } : {}),
    url: source.url,
  };
}

/**
 * Sources with imagery in a view (for the attribution line). Approximates "a tile of this
 * source is visible" by sampling a grid over the view plus the coverage vertices inside it.
 * `zoom` is the map's, rounded down: flat, it draws tiles of zoom + 1, from half a zoom on
 * + 2. `tilted` (pitched, or on the globe), MapLibre lowers the tile zoom towards the horizon
 * and raises it towards the camera: any overview tile, photos from further out.
 */
export function sourcesInView(
  sources: ResolvedSource[],
  bbox: [number, number, number, number],
  zoom: number,
  tilted = false,
  ground = false,
): ImagerySource[] {
  const tile = Math.floor(zoom) + 1;
  if (tile < IMAGERY_MIN_ZOOM) return [];
  const lo = tilted ? IMAGERY_MIN_ZOOM : tile;
  const hi = tilted ? tile + 3 : tile + 1;
  // a tile reaches up to its width beyond the view
  const [w, s, e, n] = bbox;
  const pad = 360 / 2 ** lo;
  const bounds: Box = [w - pad, s - pad, e + pad, n + pad];
  const mosaic =
    lo < ORTHO_MIN_ZOOM ||
    (ground && !sources.some((src) => src.rings.some((r) => containsBox(r, bounds))));
  const overview = mosaic && inOverview(bounds) ? [OVERVIEW_SOURCE] : [];
  const worldPad = 360 / 2 ** Math.max(lo, WORLDCOVER_MIN_ZOOM);
  if (
    mosaic &&
    hi >= WORLDCOVER_MIN_ZOOM &&
    inWorldCover([w - worldPad, s - worldPad, e + worldPad, n + worldPad])
  )
    overview.push(WORLDCOVER);
  // the photos' tiles also reach up to their width beyond the view
  const photos =
    hi >= ORTHO_MIN_ZOOM
      ? photosInView(sources, bbox, 360 / 2 ** Math.max(lo, ORTHO_MIN_ZOOM), ground)
      : [];
  return [...photos, ...overview];
}

function photosInView(
  sources: ResolvedSource[],
  bbox: [number, number, number, number],
  tileWidth: number,
  ground: boolean,
): ImagerySource[] {
  const [w, s, e, n] = bbox;
  const steps = 8;
  const samples: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++)
    for (let j = 0; j <= steps; j++)
      samples.push([w + ((e - w) * i) / steps, s + ((n - s) * j) / steps]);
  const found = new Set<ResolvedSource>();
  for (const p of samples) {
    const first = sources.find((src) => covers(src, p));
    if (first) found.add(first);
  }
  // small areas between the samples: a source whose border runs through the view, or as
  // close to it as the view's tiles stack a neighbour's photos in (tileLayers)
  const m = tileWidth + BORDER_MARGIN_DEG;
  const mLon = m / Math.cos((((s + n) / 2) * Math.PI) / 180);
  // (the same rule as there: every source there, down to one that has the whole box, such
  // as Brandenburg around Berlin)
  const near: Box = [w - mLon, s - m, e + mLon, n + m];
  const there: ResolvedSource[] = [];
  for (const src of sources) {
    if (!src.rings.some((r) => touchesBox(r, near))) continue;
    there.push(src);
    if (src.rings.some((r) => containsBox(r, near))) break;
  }
  // Both apps round the view to hundredths of a degree. Even a single survey can
  // have photos in that last half-step, e.g. on Turku's western shore.
  const rounding = 0.005;
  const view: Box = [w - rounding, s - rounding, e + rounding, n + rounding];
  // A ground tile can carry the colour of a single neighbouring publisher
  // even when the view itself is just outside its coverage.
  if (ground || there.length > 1 || there[0]?.rings.some((r) => touchesBox(r, view)))
    for (const src of there) found.add(src);
  return sources.filter((src) => found.has(src)).map((r) => r.source);
}

/**
 * Earlier years of the Dutch national aerial photos (PDOK keeps each year's flight, CC BY
 * 4.0), for the "year" picker of the aerial layer. 25 cm before 2021, 8 cm since.
 */
export const HISTORIC_YEARS = [2016, 2018, 2020, 2022, 2024] as const;
export const HISTORIC_SOURCES: ImagerySource[] = HISTORIC_YEARS.map((year) => ({
  id: `nl-${year}`,
  regions: ["NL"],
  name: `Beeldmateriaal Nederland / PDOK (${year})`,
  attribution: `Luchtfoto ${year}: Beeldmateriaal Nederland / PDOK (CC BY 4.0)`,
  license: "CC BY 4.0",
  licenseUrl: CC_BY,
  url: "https://www.pdok.nl/introductie/-/article/pdok-luchtfoto-rgb-open-",
  upstream: {
    kind: "wmts" as const,
    template: `https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/${year}_${year < 2021 ? "ortho25" : "orthoHR"}/EPSG:3857/{z}/{x}/{y}.jpeg`,
    contentType: "image/jpeg",
  },
}));
