/**
 * Licence names in attribution lines, and the licence texts they stand for.
 *
 * CC BY asks whoever shares the material to name the licence *and* give its URI or a link to
 * it (CC BY 4.0 §3(a)(1)(C)), and Datenlizenz Deutschland asks for a reference to its text. The cards show attributions as text ("Bundesnetzagentur
 * (CC BY 4.0)", a photo's "CC BY-SA 3.0 de", a publisher's "dl-de/by-2-0"), from our own
 * strings and from the feeds: `licenseParts` finds the licence names in such a line, so each
 * one can become a link. The URLs come only from this table, never from the text.
 *
 * Ported to the Android app as `core/text/Licenses.kt`.
 */

export interface LicensePart {
  /** The licence name as it is written in the text. */
  text: string;
  url: string;
}

const CC = "https://creativecommons.org";
/**
 * Countries of the ported CC licences (versions before 4.0) our photos carry, and the one for
 * intergovernmental organisations (Commons: "CC BY-SA 3.0 igo").
 */
const PORTS = new Set(["at", "be", "ch", "de", "es", "fr", "it", "lu", "nl", "pl", "igo"]);

const PATTERNS: Array<{ re: RegExp; url: (m: RegExpExecArray) => LicensePart }> = [
  {
    // CC BY 4.0, CC BY-SA 3.0 de, CC-BY 4.0 (the free ones: we don't show NC or ND material)
    re: /\bCC[ -]BY(-SA)?[ -](1\.0|2\.0|2\.5|3\.0|4\.0)(?: ([a-z]{2}|igo)(?![\w-]))?(?![\w.])/gi,
    url: (m) => {
      const port = m[3]?.toLowerCase();
      // ported licences exist before 4.0; anything else after the version isn't part of it
      const ported = port && m[2] !== "4.0" && PORTS.has(port) ? port : undefined;
      const text = ported || !m[3] ? m[0] : m[0].slice(0, -m[3].length - 1);
      return {
        text,
        url: `${CC}/licenses/by${m[1] ? "-sa" : ""}/${m[2]}/${ported ? `${ported}/` : ""}`,
      };
    },
  },
  {
    // CC0, CC0 1.0, CC 0 1.0
    re: /\bCC ?0(?: ?1\.0)?(?![\w.])/gi,
    url: (m) => ({ text: m[0], url: `${CC}/publicdomain/zero/1.0/` }),
  },
  {
    // dl-de/by-2-0, DL-DE-BY-2.0, Datenlizenz Deutschland – Namensnennung – 2.0
    re: /\bdl-de[/-]by-2[-.]0\b|\bDatenlizenz Deutschland[ –-]+Namensnennung[ –-]+(?:Version )?2\.0\b/gi,
    url: (m) => ({ text: m[0], url: "https://www.govdata.de/dl-de/by-2-0" }),
  },
  {
    re: /\bdl-de[/-]zero-2[-.]0\b|\bDatenlizenz Deutschland[ –-]+Zero[ –-]+(?:Version )?2\.0\b/gi,
    url: (m) => ({ text: m[0], url: "https://www.govdata.de/dl-de/zero-2-0" }),
  },
  {
    // the Overture Maps places (docs/data-sources/overture-places.md): Overture's own licence,
    // Foursquare's and the database we derive from OSM's
    re: /\bCDLA[ -]Permissive[ -]2\.0\b/gi,
    url: (m) => ({ text: m[0], url: "https://cdla.dev/permissive-2-0/" }),
  },
  {
    re: /\bApache[ -](?:License[ ,]+(?:Version )?)?2\.0\b/gi,
    url: (m) => ({ text: m[0], url: "https://www.apache.org/licenses/LICENSE-2.0" }),
  },
  {
    // (a sentence may end after it: "under the ODbL.")
    re: /\bODbL(?: ?1\.0)?(?!\w|\.\d)/g,
    url: (m) => ({ text: m[0], url: "https://opendatacommons.org/licenses/odbl/1-0/" }),
  },
  {
    re: /\bModellicentie Gratis Hergebruik(?: v?1\.0)?(?![\w.])/gi,
    url: (m) => ({
      text: m[0],
      url: "https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0",
    }),
  },
  {
    re: /\bMaps Data Amsterdam\b/g,
    url: (m) => ({ text: m[0], url: "https://maps.amsterdam.nl/open_geodata/terms.php" }),
  },
  {
    re: /\bFuentes de agua para beber\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://datos.madrid.es/dataset/300051-0-fuentes/information",
    }),
  },
  {
    re: /\bAseos públicos fijos con publicidad\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://datos.madrid.es/dataset/300103-0-aseos-publicos-operativos/information",
    }),
  },
  {
    re: /Öffentliche WC-Anlagen Graz\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://www.data.gv.at/datasets/oeffentliche-wc-anlagen-graz",
    }),
  },
  {
    re: /\bMIT\b/g,
    url: (m) => ({ text: m[0], url: "https://opensource.org/license/mit" }),
  },
  {
    re: /\bCeCarburant\b/g,
    url: (m) => ({ text: m[0], url: "https://cecarburant.ro" }),
  },
  {
    re: /\bwww\.cyfuel\.online\b/g,
    url: (m) => ({ text: m[0], url: "https://www.cyfuel.online/data/prices.json" }),
  },
  // the timetables' (scripts/data/transit-feeds.py): the UK's and Norway's
  {
    re: /\b(?:OGL 3\.0(?![\w.])|Open Government Licence v3\.0\b)/g,
    url: (m) => ({
      text: m[0],
      url: "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
    }),
  },
  {
    re: /\bNLOD 2\.0(?![\w.])/g,
    url: (m) => ({ text: m[0], url: "https://data.norge.no/nlod/en/2.0" }),
  },
  {
    // its first version (JCDecaux's bikes)
    re: /\bLicence Ouverte (?:v(?:ersion )?)?1\.0(?![\w.])/gi,
    url: (m) => ({
      text: m[0],
      url: "https://www.etalab.gouv.fr/wp-content/uploads/2014/05/Licence_Ouverte.pdf",
    }),
  },
  {
    // Romania's open licence (its train timetable)
    re: /\bOGL-ROU-1\.0(?![\w.])/g,
    url: (m) => ({
      text: m[0],
      url: "https://data.gov.ro/base/images/logoinst/OGL-ROU-1.0.pdf",
    }),
  },
  {
    // the French state's open licence, also "Licence Ouverte / Open Licence version 2.0" (Bison Futé's
    // traffic data, French timetables, IGN's aerial photos, the national address base)
    // (Panoramax writes "etalab-2.0")
    re: /\b(?:Licence Ouverte(?: \/ Open Licence)?(?: (?:v(?:ersion )?)?2\.0)?|etalab-2\.0)(?![\w.])/gi,
    url: (m) => ({
      text: m[0],
      url: "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf",
    }),
  },
  {
    // the Estonian land board's (its aerial photos)
    re: /\bEstonian open data licence\b/gi,
    url: (m) => ({ text: m[0], url: "https://geoportaal.maaruum.ee/opendata-licence" }),
  },
  {
    // the Faroese Environment Agency's (its aerial photos), which ask for a link to them
    re: /\bFøroyakort terms\b/gi,
    url: (m) => ({
      text: m[0],
      url: "https://www.foroyakort.fo/um-foeroyakort/terms-and-conditions-in-english",
    }),
  },
  {
    re: /\bEspoon ortokartta 2024\b/g,
    url: (m) => ({ text: m[0], url: "https://www.espoo.fi/fi/paikkatiedon-avoin-data" }),
  },
  {
    re: /\bTurun ilmakuva 2026 True ortho\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://avoindata.suomi.fi/data/fi/apiset/turun-wms-palvelu",
    }),
  },
  {
    re: /Drone imagery from Náttúrufræðistofnun – Akureyri/g,
    url: (m) => ({
      text: m[0],
      url: "https://gatt.natt.is/geonetwork/srv/api/records/f2fd04a5-e4f6-4a98-802b-b3b9077dde43?language=eng",
    }),
  },
  {
    re: /Drone imagery from Náttúrufræðistofnun – Búðardalur/g,
    url: (m) => ({
      text: m[0],
      url: "https://gatt.natt.is/geonetwork/srv/api/records/1f72f031-d911-4514-be4f-43522aa1677d?language=eng",
    }),
  },
  {
    re: /Drone imagery from Náttúrufræðistofnun – Hólmavík/g,
    url: (m) => ({
      text: m[0],
      url: "https://gatt.natt.is/geonetwork/srv/api/records/e0b4e0b0-7a03-4a52-a336-5f562b725210?language=eng",
    }),
  },
  {
    re: /Dikeveien, 19 Jul 2026/g,
    url: (m) => ({
      text: m[0],
      url: "https://api.openaerialmap.org/meta/6a5d486cac94857a6f4ad028",
    }),
  },
  {
    // Croatia asks for a link to the published data as well as its open licence.
    re: /\bDOF5 2025\/26\b/g,
    url: (m) => ({ text: m[0], url: "https://geoportal.dgu.hr/cms/podaci-i-servisi/" }),
  },
  {
    // Croatia's address register and orthophotos
    re: /\bOtvorena dozvola\b/gi,
    url: (m) => ({ text: m[0], url: "https://data.gov.hr/otvorena-dozvola" }),
  },
  {
    // Serbia's and Strætó's in Iceland (their timetables)
    re: /\bSODL\b/g,
    url: (m) => ({ text: m[0], url: "https://data.gov.rs/sr/terms/" }),
  },
  {
    // Madrid's (its timetables)
    re: /\bCRTM open data\b/g,
    url: (m) => ({ text: m[0], url: "https://www.crtm.es/licencia-de-uso" }),
  },
  {
    re: /\bKoleje Małopolskie open data\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://bip.malopolska.pl/malopolskiekoleje,p,YWN0aXZlOjI5MzQxNjc.html",
    }),
  },
  {
    re: /\bMZK-Pabianice open data\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://komunikacjapabianice.pl/dokumenty/otwarte-dane-rozkladowe-gtfs/",
    }),
  },
  {
    re: /\bZIM Słupsk open data\b/g,
    url: (m) => ({ text: m[0], url: "https://zimslupsk.pl/otwarte-dane.html" }),
  },
  {
    re: /\bMZK Zielona Góra open data\b/g,
    url: (m) => ({ text: m[0], url: "https://www.mzk.zgora.pl/dla-deweloperow" }),
  },
  {
    // Barcelona's metropolitan authority's (its timetables)
    re: /\bAMB open data\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://www.amb.cat/s/web/area-metropolitana/dades-obertes/condicions-d-us.html",
    }),
  },
  {
    re: /\bPOLREGIO open data\b/g,
    url: (m) => ({ text: m[0], url: "https://polregio.pl/pl/bip/rozklad-jazdy/" }),
  },
  {
    // Warsaw's (its timetables)
    re: /\bZTM open data\b/g,
    url: (m) => ({ text: m[0], url: "https://www.ztm.waw.pl/pliki-do-pobrania/dane-rozkladowe/" }),
  },
  {
    // the French transport authorities' (Paris' timetables)
    re: /\bLicence Mobilités(?!\w)/g,
    url: (m) => ({ text: m[0], url: "https://cloud.fabmob.io/s/CJCEzKosfqqNBEx" }),
  },
  {
    re: /\bStrætó open data\b/g,
    url: (m) => ({ text: m[0], url: "https://www.straeto.is/en/open-data" }),
  },
  {
    // the Italian state's (its fuel prices)
    re: /\bIODL 2\.0(?![\w.])/g,
    url: (m) => ({ text: m[0], url: "https://www.dati.gov.it/iodl/2.0/" }),
  },
  {
    // the Catalan government's (its traffic reports)
    re: /\bLlicència oberta d['’]ús d['’]informació [-–] Catalunya\b/gi,
    url: (m) => ({
      text: m[0],
      url: "https://web.gencat.cat/ca/generalitat/dades-indicadors/dades-obertes/llicencies",
    }),
  },
  {
    // opendata.swiss's terms "Open use. Must provide the source. Commercial use only with
    // permission" (the Swiss charging data, BFE)
    re: /\bOpendata BY ASK\b/gi,
    url: (m) => ({ text: m[0], url: "https://opendata.swiss/en/terms-of-use#terms_by_ask" }),
  },
  {
    // "Open use. Must provide the source" (Switzerland's shared bikes and scooters, BFE)
    re: /\bOpendata BY\b(?! ASK)/gi,
    url: (m) => ({ text: m[0], url: "https://opendata.swiss/en/terms-of-use#terms_by" }),
  },
  {
    // not a licence: a dataset whose terms ask for its title linked (BFE's "author, title
    // and link to the dataset")
    re: /\bLadestationen für Elektroautos\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://opendata.swiss/de/dataset/ladestationen-fuer-elektroautos",
    }),
  },
  {
    // the same for Switzerland's shared bikes and scooters
    re: /\bLocations and availability of shared mobility services in real time\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://opendata.swiss/en/dataset/standorte-und-verfugbarkeit-von-shared-mobility-angeboten",
    }),
  },
  {
    // not licences: the publishers of charging data who ask for a link to the source
    re: /\bdigitraffic\.fi\b/g,
    url: (m) => ({ text: m[0], url: "https://www.digitraffic.fi/en/" }),
  },
  {
    re: /\bev\.vialietuva\.lt\b/g,
    url: (m) => ({ text: m[0], url: "https://ev.vialietuva.lt/en/data-provision" }),
  },
  // Weather publishers and the terms for their maps.
  {
    re: /\balerts\.fmi\.fi\b/g,
    url: (m) => ({ text: m[0], url: "https://alerts.fmi.fi/cap/feed/atom_fi-FI.xml" }),
  },
  {
    re: /\bDHMZ\b/g,
    url: (m) => ({ text: m[0], url: "https://meteo.hr/upozorenja/Croatia_Sea_Regions.tar" }),
  },
  {
    re: /\bopendata\.geo\.meteoromania\.ro\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://opendata.geo.meteoromania.ro/catalog/ro.anm.warnings/",
    }),
  },
  {
    re: /\bFuente: AEMET\b/g,
    url: (m) => ({ text: m[0], url: "https://www.aemet.es/es/nota_legal" }),
  },
  // The air networks’ source links, including FMI’s list of licensors.
  {
    re: /Department of Labour Inspection \(Cyprus\)/g,
    url: (m) => ({
      text: m[0],
      url: "https://www.data.gov.cy/index.php/el/dataset/trehoyses-metriseis-atmosfairikon-rypon-api",
    }),
  },
  {
    re: /Datenquelle: Land Oberösterreich - data\.ooe\.gv\.at/g,
    url: (m) => ({
      text: m[0],
      url: "https://www.data.gv.at/katalog/datasets/505a4929-6fb4-4dea-b7ea-048b5789ae29",
    }),
  },
  {
    re: /Amt für Umwelt und Energie Basel-Stadt/g,
    url: (m) => ({ text: m[0], url: "https://data.bs.ch/explore/?q=Luftqualit%C3%A4t%20Station" }),
  },
  {
    re: /Miljødirektoratet/g,
    url: (m) => ({
      text: m[0],
      url: "https://api-luftmalinger.miljodirektoratet.no/swagger/index.html",
    }),
  },
  {
    re: /FMI \/ mittausverkot/g,
    url: (m) => ({ text: m[0], url: "https://www.ilmatieteenlaitos.fi/liite-2" }),
  },
  {
    re: /zrak\.fhmzbih\.gov\.ba/g,
    url: (m) => ({ text: m[0], url: "https://zrak.fhmzbih.gov.ba/" }),
  },
  {
    re: /\bElektro Ladestandorte Hamburg/g,
    url: (m) => ({
      text: m[0],
      url: "https://suche.transparenz.hamburg.de/dataset/elektro-ladestandorte-hamburg40",
    }),
  },
  {
    re: /\bINDIGO Group\b/g,
    url: (m) => ({
      text: m[0],
      url: "https://github.com/JannikHerter/openwebmap/blob/main/docs/data-sources/charging.md#indigo",
    }),
  },
  {
    re: /\bBelib’/g,
    url: (m) => ({
      text: m[0],
      url: "https://github.com/JannikHerter/openwebmap/blob/main/docs/data-sources/charging.md#belib",
    }),
  },
  {
    re: /\bLetEl/g,
    url: (m) => ({
      text: m[0],
      url: "https://businessservice.dataudveksler.app.vd.dk/api/Dataset/1314",
    }),
  },
  {
    // not a licence either: MeteoAlarm's terms ask for this link with its warnings
    re: /\bwww\.meteoalarm\.org\b/g,
    url: (m) => ({ text: m[0], url: "https://meteoalarm.org/en/live/" }),
  },
];

/**
 * The text split into plain text and the licence names in it, each with its licence's URL:
 * "Bundesnetzagentur (CC BY 4.0)" → ["Bundesnetzagentur (", { text: "CC BY 4.0", url }, ")"].
 * A text without a known licence comes back as one string.
 */
export function licenseParts(text: string): Array<string | LicensePart> {
  const found: Array<{ start: number; end: number; url: string }> = [];
  for (const { re, url } of PATTERNS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const part = url(m);
      found.push({ start: m.index, end: m.index + part.text.length, url: part.url });
    }
  }
  found.sort((a, b) => a.start - b.start);
  const parts: Array<string | LicensePart> = [];
  let at = 0;
  for (const f of found) {
    if (f.start < at) continue;
    if (f.start > at) parts.push(text.slice(at, f.start));
    parts.push({ text: text.slice(f.start, f.end), url: f.url });
    at = f.end;
  }
  if (at < text.length || !parts.length) parts.push(text.slice(at));
  return parts;
}

/** The URL of the licence `name` stands for, if the whole of it is one we know. */
export function licenseUrl(name: string): string | undefined {
  const parts = licenseParts(name.trim());
  const only = parts.length === 1 ? parts[0] : undefined;
  return typeof only === "object" ? only.url : undefined;
}
