import type { FeedStatus } from "@openwebmap/shared";
import { Feed, type FeedInfo } from "@openwebmap/shared/feeds";

export type { Feed };

/**
 * The data feeds this service reads, for `GET /v1/sources`: who publishes them and from which
 * age on one counts as dead (`maxAgeS`, a day when not given). The monitor tells the operator
 * then (scripts/monitor/feeds.py), so the limits leave room for a publisher's bad afternoon, a
 * weekend and a long holiday, whichever the feed knows. Warnings have the shortest: a missing
 * one hurts at once.
 */

const MINUTE = 60;
const HOUR = 3600;
const DAY = 24 * HOUR;
const WARNINGS_MAX_AGE = 2 * HOUR;
/** Feeds asked only while someone looks are asked by us after this long (`askIdle`). */
const IDLE = HOUR;

const DWD = {
  publisher: "Deutscher Wetterdienst",
  license: "CC BY 4.0",
  attribution: "Deutscher Wetterdienst",
};
const GEOSPHERE = {
  country: "AT",
  publisher: "GeoSphere Austria",
  license: "CC BY 4.0",
  attribution: "GeoSphere Austria",
};
const OCPDB = {
  country: "DE",
  publisher: "MobiData BW and the operators",
  license: "CC0, CC BY 4.0 or Datenlizenz Deutschland 2.0, per operator",
  attribution: "MobiData BW ®",
  homepage: "https://api.mobidata-bw.de/ocpdb/documentation/public.html",
  provides: ["charging"],
};
const BFE = {
  country: "CH",
  publisher: "Swiss Federal Office of Energy",
  license: "Opendata BY ASK",
  attribution: "Swiss Federal Office of Energy (SFOE)",
  homepage: "https://opendata.swiss/en/dataset/ladestationen-fuer-elektroautos",
  provides: ["charging"],
};
const IRVE = {
  country: "FR",
  publisher: "transport.data.gouv.fr and the operators",
  license: "Licence Ouverte 2.0",
  attribution: "transport.data.gouv.fr, Base nationale des IRVE",
  homepage: "https://transport.data.gouv.fr/",
  provides: ["charging"],
};
const FINTRAFFIC = {
  country: "FI",
  publisher: "Fintraffic and the operators",
  license: "CC BY 4.0",
  attribution: "Fintraffic / digitraffic.fi",
  homepage: "https://www.digitraffic.fi/en/",
  provides: ["charging"],
};
const VIA_LIETUVA = {
  country: "LT",
  publisher: "Via Lietuva and the operators",
  license: "CC BY 4.0",
  attribution: "Via Lietuva",
  homepage: "https://ev.vialietuva.lt/",
  provides: ["charging"],
};
const TII = {
  country: "IE",
  publisher: "Transport Infrastructure Ireland and the operators",
  license: "CC BY 4.0",
  attribution: "Transport Infrastructure Ireland",
  homepage: "https://dxp.tii.ie/",
  provides: ["charging"],
};
const YME = {
  country: "GR",
  publisher: "Greek Ministry of Infrastructure and Transport and the operators",
  license: "CC BY 4.0",
  attribution: "Hellenic Ministry of Infrastructure and Transport",
  homepage: "https://electrokinisi.yme.gov.gr/",
  provides: ["charging"],
};
export const VDL_DATASET =
  "https://data.public.lu/fr/datasets/mobilite-emplacements-de-parking-libres/";
const RDW = {
  country: "NL",
  publisher: "RDW",
  license: "CC0",
  attribution: "RDW",
  homepage: "https://npropendata.rdw.nl/parkingdata/v2/",
  provides: ["parking"],
};

const INFO = {
  hamburg: {
    name: "Elektro Ladestandorte Hamburg charge points",
    country: "DE",
    publisher: "Freie und Hansestadt Hamburg, Behörde für Wirtschaft und Innovation",
    license: "dl-de/by-2-0",
    attribution: "Freie und Hansestadt Hamburg, Behörde für Wirtschaft und Innovation",
    homepage: "https://suche.transparenz.hamburg.de/dataset/elektro-ladestandorte-hamburg40",
    provides: ["charging"],
    pollIntervalS: 5 * MINUTE,
  },
  belib: {
    name: "Belib’ charge points",
    country: "FR",
    publisher:
      "Ville de Paris, Direction de la Voirie et des Déplacements / Total Marketing France",
    license: "ODbL 1.0",
    attribution:
      "Ville de Paris, Direction de la Voirie et des Déplacements / Total Marketing France",
    homepage:
      "https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/belib-points-de-recharge-pour-vehicules-electriques-disponibilite-temps-reel",
    provides: ["charging"],
    pollIntervalS: 5 * MINUTE,
  },
  indigo: {
    name: "INDIGO charge points",
    country: "BE",
    publisher: "INDIGO Group",
    license: "ODbL 1.0",
    attribution: "INDIGO Group",
    homepage:
      "https://transportdata.be/dataset/27f1357d-71ee-48cb-84a1-96f3f4f034b8/resource/d4bc8ddd-c80f-4330-98e5-d86e5b2147c3",
    provides: ["charging"],
    pollIntervalS: DAY,
    maxAgeS: 3 * DAY,
    maxDataAgeS: 90 * DAY,
  },
  letel: {
    name: "LetEl charge points",
    country: "DK",
    publisher: "SoftControl A/S",
    license: "CC BY 4.0",
    attribution: "SoftControl A/S",
    homepage: "https://businessservice.dataudveksler.app.vd.dk/api/Dataset/1314",
    provides: ["charging"],
    pollIntervalS: 5 * MINUTE,
  },
  greenmobility: {
    name: "Green Mobility charge points",
    country: "IT",
    publisher: "STA / NOI Open Data Hub / Route220",
    license: "CC0",
    attribution: "STA / NOI Open Data Hub / Route220",
    homepage: "https://charge.greenmobility.bz.it/it/",
    provides: ["charging"],
    pollIntervalS: 10 * MINUTE,
  },
  evolt: {
    name: "Evolt Network charge points",
    country: "GB",
    publisher: "Evolt Network",
    license: "OGL 3.0",
    attribution: "Evolt Network",
    homepage: "https://evoltnetwork.co.uk/faqs/",
    provides: ["charging"],
    pollIntervalS: 10 * MINUTE,
  },
  chargyuk: {
    name: "char.gy charge points",
    country: "GB",
    publisher: "char.gy",
    license: "OGL 3.0",
    attribution: "char.gy",
    homepage:
      "https://help.char.gy/support/solutions/articles/77000576948-public-charge-point-regulations-2023",
    provides: ["charging"],
    pollIntervalS: DAY,
    maxAgeS: 3 * DAY,
  },
  ndw: {
    name: "NDW DOT-NL charge points",
    country: "NL",
    publisher: "Nationaal Dataportaal Wegverkeer (NDW)",
    license: "CC0",
    attribution: "NDW",
    homepage: "https://opendata.ndw.nu/",
    provides: ["charging"],
    pollIntervalS: 5 * MINUTE,
  },
  chargy: {
    name: "Chargy charge points",
    country: "LU",
    publisher: "Chargy",
    license: "CC0",
    attribution: "Chargy",
    homepage:
      "https://data.public.lu/en/datasets/bornes-de-chargement-publiques-pour-voitures-electriques/",
    provides: ["charging"],
    pollIntervalS: 5 * MINUTE,
  },
  bnetza: {
    name: "Ladesäulenregister",
    country: "DE",
    publisher: "Bundesnetzagentur",
    license: "CC BY 4.0",
    attribution: "Bundesnetzagentur",
    homepage:
      "https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/E-Mobilitaet/start.html",
    provides: ["charging"],
    pollIntervalS: DAY,
    // a register that changes every few weeks
    maxAgeS: 7 * DAY,
  },
  ocpdb: {
    ...OCPDB,
    name: "OCPDB charge points and prices",
    pollIntervalS: 6 * HOUR,
    maxAgeS: 2 * DAY,
  },
  "ocpdb-live": { ...OCPDB, name: "OCPDB live states", pollIntervalS: MINUTE },
  bfe: {
    ...BFE,
    name: "ich-tanke-strom.ch charge points",
    pollIntervalS: 6 * HOUR,
    maxAgeS: 2 * DAY,
  },
  "bfe-live": { ...BFE, name: "ich-tanke-strom.ch live states", pollIntervalS: 2 * MINUTE },
  irve: {
    ...IRVE,
    name: "Base nationale des IRVE",
    pollIntervalS: DAY,
    maxAgeS: 3 * DAY,
  },
  "irve-live": { ...IRVE, name: "Base nationale des IRVE, live states", pollIntervalS: 5 * MINUTE },
  fintraffic: {
    ...FINTRAFFIC,
    name: "Digitraffic charge points and prices",
    pollIntervalS: 6 * HOUR,
    maxAgeS: 2 * DAY,
  },
  "fintraffic-live": {
    ...FINTRAFFIC,
    name: "Digitraffic charge points, live states",
    pollIntervalS: 5 * MINUTE,
  },
  vialietuva: {
    ...VIA_LIETUVA,
    name: "Via Lietuva charge points and prices",
    pollIntervalS: 6 * HOUR,
    maxAgeS: 2 * DAY,
  },
  "vialietuva-live": {
    ...VIA_LIETUVA,
    name: "Via Lietuva charge points, live states",
    pollIntervalS: 5 * MINUTE,
  },
  tii: {
    ...TII,
    name: "TII Data Exchange Platform charge points and prices",
    pollIntervalS: 6 * HOUR,
    maxAgeS: 2 * DAY,
  },
  "tii-live": {
    ...TII,
    name: "TII Data Exchange Platform charge points, live states",
    pollIntervalS: 5 * MINUTE,
  },
  yme: {
    ...YME,
    name: "Electrokinisi charge points and prices",
    pollIntervalS: DAY,
    maxAgeS: 3 * DAY,
  },
  "yme-live": {
    ...YME,
    name: "Electrokinisi charge points, live states",
    pollIntervalS: 10 * MINUTE,
  },
  ecomovement: {
    name: "Eco-Movement charge points",
    country: "BE",
    publisher: "Eco-Movement",
    license: "CC BY 4.0",
    attribution: "Eco-Movement",
    homepage: "https://transportdata.be/",
    provides: ["charging"],
    pollIntervalS: DAY,
    maxAgeS: 3 * DAY,
  },
  "mobidata-bw": {
    name: "MobiData BW ParkAPI",
    country: "DE",
    publisher: "MobiData BW and its publishers",
    license: "Datenlizenz Deutschland, CC BY 4.0 or CC0, per publisher",
    attribution: "MobiData BW and its publishers",
    homepage: "https://www.mobidata-bw.de/",
    provides: ["parking"],
    pollIntervalS: 5 * MINUTE,
  },
  rdw: { ...RDW, name: "RDW car parks", pollIntervalS: DAY, maxAgeS: 3 * DAY },
  "rdw-live": { ...RDW, name: "RDW live counts", pollIntervalS: 15 * MINUTE },
  gent: {
    name: "Real time bezetting parkeergarages Gent",
    country: "BE",
    publisher: "Mobiliteitsbedrijf Gent",
    license: "Modellicentie Gratis Hergebruik",
    attribution: "Mobiliteitsbedrijf Gent",
    homepage: "https://data.stad.gent/explore/dataset/bezetting-parkeergarages-real-time/",
    provides: ["parking"],
    pollIntervalS: 5 * MINUTE,
  },
  vdl: {
    name: "Mobilité - Emplacements de parking libres",
    country: "LU",
    publisher: "Ville de Luxembourg",
    license: "CC BY 4.0",
    attribution: "Ville de Luxembourg (CC BY 4.0), modified",
    homepage: VDL_DATASET,
    provides: ["parking"],
    pollIntervalS: 5 * MINUTE,
  },
  zurich: {
    name: "Swimming pools in Zürich",
    country: "CH",
    publisher: "Sportamt Stadt Zürich",
    license: "CC0",
    attribution: "Sportamt Stadt Zürich",
    homepage: "https://data.stadt-zuerich.ch/dataset/ssd_spo_badi_aktuell",
    provides: ["occupancy"],
    pollIntervalS: 15 * MINUTE,
    maxAgeS: 3 * DAY,
  },
  "fuel-be": {
    name: "Statbel maximum prices",
    country: "BE",
    publisher: "FPS Economy via Statbel",
    license: "CC BY 4.0",
    attribution: "Statbel",
    homepage: "https://bestat.statbel.fgov.be/",
    provides: ["fuel"],
    pollIntervalS: 3 * HOUR,
    maxAgeS: 2 * DAY,
  },
  "fuel-lu": {
    name: "STATEC maximum prices",
    country: "LU",
    publisher: "Ministry of the Economy via STATEC",
    license: "CC0",
    attribution: "STATEC",
    homepage: "https://lustat.statec.lu/",
    provides: ["fuel"],
    pollIntervalS: 3 * HOUR,
    // (LUSTAT answers HTTP 500 now and then)
    maxAgeS: 2 * DAY,
  },
  "fuel-fr": {
    name: "prix-carburants.gouv.fr",
    country: "FR",
    publisher: "Ministère de l’Économie",
    license: "Licence Ouverte 2.0",
    attribution: "Ministère de l’Économie, prix-carburants.gouv.fr",
    homepage: "https://www.prix-carburants.gouv.fr/rubrique/opendata/",
    provides: ["fuel"],
    pollIntervalS: 30 * MINUTE,
  },
  "fuel-it": {
    name: "Osservaprezzi carburanti",
    country: "IT",
    publisher: "Ministero delle Imprese e del Made in Italy",
    license: "IODL 2.0",
    attribution: "Ministero delle Imprese e del Made in Italy",
    homepage:
      "https://www.mimit.gov.it/it/open-data/elenco-dataset/carburanti-prezzi-praticati-e-anagrafica-degli-impianti",
    provides: ["fuel"],
    pollIntervalS: 3 * HOUR,
    // its newest prices are up to two days old on a normal day
    maxAgeS: 4 * DAY,
  },
  "fuel-pt": {
    name: "Preços dos combustíveis",
    country: "PT",
    publisher: "Direção-Geral de Energia e Geologia (DGEG)",
    license: "free reuse, naming source and time",
    attribution: "Direção-Geral de Energia e Geologia (DGEG)",
    homepage: "https://precoscombustiveis.dgeg.gov.pt/",
    provides: ["fuel"],
    pollIntervalS: 3 * HOUR,
    maxAgeS: 3 * DAY,
  },
  "fuel-es": {
    name: "Precios de carburantes",
    country: "ES",
    publisher: "Ministerio para la Transición Ecológica y el Reto Demográfico",
    license: "CC BY 4.0",
    attribution: "Ministerio para la Transición Ecológica y el Reto Demográfico",
    homepage:
      "https://catalogo.datosabiertos.miteco.gob.es/catalogo/dataset/902a266d-5ba2-4735-a378-45818ba5a4f4",
    provides: ["fuel"],
    pollIntervalS: 3 * HOUR,
    // (it answered 503 for a while in December 2026)
    maxAgeS: 2 * DAY,
  },
  "fuel-gb": {
    name: "Fuel Finder",
    country: "GB",
    publisher: "UK Government Fuel Finder via FuelCosts.co.uk",
    license: "OGL 3.0",
    attribution: "UK Government Fuel Finder via FuelCosts.co.uk",
    homepage: "https://fuelcosts.co.uk/download",
    provides: ["fuel"],
    pollIntervalS: 30 * MINUTE,
    maxAgeS: 6 * HOUR,
  },
  "fuel-ro": {
    name: "CeCarburant",
    country: "RO",
    publisher: "CeCarburant",
    license: "CC BY 4.0",
    attribution: "CeCarburant",
    homepage: "https://cecarburant.ro",
    provides: ["fuel"],
    pollIntervalS: 2 * HOUR,
    maxAgeS: DAY,
  },
  "fuel-cy": {
    name: "CyFuel",
    country: "CY",
    publisher:
      "CyFuel / Retail Fuel Price Observatory, Cyprus Ministry of Energy, Commerce and Industry",
    license: "CC BY-SA 4.0",
    attribution:
      "CyFuel / Retail Fuel Price Observatory, Cyprus Ministry of Energy, Commerce and Industry",
    homepage: "https://www.cyfuel.online/about",
    provides: ["fuel"],
    pollIntervalS: DAY,
    maxAgeS: 36 * HOUR,
  },
  "fuel-is": {
    name: "Gasvaktin",
    country: "IS",
    publisher: "Gasvaktin © 2016 gasvaktin",
    license: "MIT",
    attribution: "Gasvaktin © 2016 gasvaktin",
    homepage: "https://github.com/gasvaktin/gasvaktin",
    provides: ["fuel"],
    pollIntervalS: HOUR,
    maxAgeS: 3 * DAY,
  },
  eea: {
    name: "Air Quality Download Service (E2a, provisional)",
    country: "EU",
    publisher: "European Environment Agency",
    license: "CC BY 4.0",
    attribution: "Measurements © EEA, stations © European Commission. Index by OpenWebMap.",
    homepage: "https://eeadmz1-downloads-webapp.azurewebsites.net/",
    provides: ["air-quality"],
    pollIntervalS: HOUR,
    maxAgeS: 4 * HOUR,
  },
  uba: {
    name: "Luftdaten",
    country: "DE",
    publisher: "Umweltbundesamt",
    license: "Datenlizenz Deutschland – Namensnennung – 2.0",
    attribution: "Umweltbundesamt mit Daten der Messnetze der Länder und des Bundes",
    homepage: "https://www.umweltbundesamt.de/daten/luft/luftdaten",
    provides: ["air-quality"],
    pollIntervalS: HOUR,
  },
  ircel: {
    name: "IRCEL-CELINE",
    country: "BE",
    publisher: "Belgian Interregional Environment Agency (IRCEL-CELINE)",
    license: "CC BY 4.0",
    attribution: "IRCEL-CELINE",
    homepage: "https://www.irceline.be/en/documentation/open-data",
    provides: ["air-quality"],
    pollIntervalS: HOUR,
  },
  "warnings-aemet": {
    name: "AEMET Meteoalerta",
    country: "ES",
    publisher: "Agencia Estatal de Meteorología",
    license: "AEMET reuse terms",
    attribution: "Fuente: AEMET",
    homepage: "https://www.aemet.es/es/rss_info/avisos/esp",
    provides: ["warnings"],
    pollIntervalS: 5 * MINUTE,
    maxAgeS: WARNINGS_MAX_AGE,
    maxDataAgeS: DAY,
  },
  "warnings-fmi": {
    name: "FMI warnings",
    country: "FI",
    publisher: "Finnish Meteorological Institute",
    license: "CC BY 4.0",
    attribution: "Finnish Meteorological Institute",
    homepage: "https://alerts.fmi.fi/cap/feed/atom_fi-FI.xml",
    provides: ["warnings"],
    pollIntervalS: 5 * MINUTE,
    maxAgeS: WARNINGS_MAX_AGE,
    maxDataAgeS: DAY,
  },
  "warnings-anm": {
    name: "ANM nowcasting",
    country: "RO",
    publisher: "Romanian National Meteorological Administration (ANM)",
    license: "CC BY 4.0",
    attribution:
      "Romanian National Meteorological Administration (ANM) — Meteo Romania Open Data Portal (opendata.geo.meteoromania.ro)",
    homepage: "https://opendata.geo.meteoromania.ro/catalog/ro.anm.warnings/",
    provides: ["warnings"],
    pollIntervalS: 5 * MINUTE,
    maxAgeS: WARNINGS_MAX_AGE,
  },
  "warnings-de": {
    ...DWD,
    name: "DWD weather warnings",
    country: "DE",
    homepage: "https://www.dwd.de/warnungen",
    provides: ["warnings"],
    pollIntervalS: 5 * MINUTE,
    maxAgeS: WARNINGS_MAX_AGE,
  },
  "warnings-nl": {
    name: "KNMI weather warnings",
    country: "NL",
    publisher: "KNMI",
    license: "CC BY 4.0",
    attribution: "KNMI",
    homepage: "https://dataplatform.knmi.nl/dataset/knmi-public-weather-warnings-1-0",
    provides: ["warnings"],
    pollIntervalS: 10 * MINUTE,
    // everyone shares the anonymous key's quota: it is refused for an hour or two now and then
    maxAgeS: process.env.KNMI_API_KEY ? WARNINGS_MAX_AGE : 6 * HOUR,
  },
  "warnings-at": {
    ...GEOSPHERE,
    name: "GeoSphere weather warnings",
    homepage: "https://warnungen.zamg.at/",
    provides: ["warnings"],
    pollIntervalS: 5 * MINUTE,
    maxAgeS: WARNINGS_MAX_AGE,
  },
  "warnings-lu": {
    name: "MeteoLux weather warnings",
    country: "LU",
    publisher: "MeteoLux",
    license: "CC0",
    attribution: "MeteoLux",
    homepage: "https://www.meteolux.lu/",
    provides: ["warnings"],
    pollIntervalS: 10 * MINUTE,
    maxAgeS: WARNINGS_MAX_AGE,
  },
  "radar-de": {
    ...DWD,
    name: "DWD rain radar",
    country: "DE",
    homepage: "https://www.dwd.de/opendata",
    provides: ["radar"],
    pollIntervalS: IDLE,
    maxAgeS: 6 * HOUR,
  },
  "radar-ch": {
    name: "MeteoSwiss rain radar",
    country: "CH",
    publisher: "MeteoSwiss",
    license: "CC BY 4.0",
    attribution: "Source: MeteoSwiss",
    homepage: "https://opendatadocs.meteoswiss.ch/",
    provides: ["radar"],
    pollIntervalS: IDLE,
  },
  "radar-at": {
    ...GEOSPHERE,
    name: "GeoSphere rain nowcast",
    homepage: "https://data.hub.geosphere.at/dataset/nowcast-v1-15min-1km",
    provides: ["radar"],
    pollIntervalS: IDLE,
  },
  "radar-eu": {
    name: "EUMETNET OPERA rain radar",
    country: "EU",
    publisher: "EUMETNET OPERA",
    license: "CC BY 4.0",
    attribution: "EUMETNET OPERA",
    homepage: "https://www.eumetnet.eu/observations/weather-radar-network/",
    provides: ["radar"],
    pollIntervalS: IDLE,
  },
  "radar-it": {
    name: "Radar-DPC surface rainfall intensity",
    country: "IT",
    publisher: "Dipartimento della Protezione Civile",
    license: "CC BY-SA 4.0",
    attribution: "Radar-DPC",
    homepage: "https://dpc-radar.readthedocs.io/it/latest/",
    provides: ["radar"],
    pollIntervalS: IDLE,
  },
  "forecast-dwd": {
    ...DWD,
    name: "DWD MOSMIX forecasts",
    country: "EU",
    homepage: "https://www.dwd.de/opendata",
    provides: ["forecast"],
    pollIntervalS: IDLE,
  },
  "weather-map": {
    ...DWD,
    name: "DWD ICON-EU model",
    country: "EU",
    homepage: "https://www.dwd.de/opendata",
    provides: ["forecast"],
    pollIntervalS: IDLE,
  },
  "forecast-metno": {
    name: "MET Norway forecasts",
    country: "EU",
    publisher: "MET Norway",
    license: "CC BY 4.0",
    attribution: "Based on data from MET Norway",
    homepage: "https://api.met.no/",
    provides: ["forecast"],
    pollIntervalS: IDLE,
  },
  mangrove: {
    name: "Mangrove reviews",
    country: "EU",
    publisher: "Mangrove",
    license: "CC BY 4.0",
    attribution: "Mangrove",
    homepage: "https://mangrove.reviews/",
    provides: ["reviews"],
    pollIntervalS: 10 * MINUTE,
    maxAgeS: 2 * DAY,
  },
} satisfies Record<string, Omit<FeedInfo, "id">>;

export type PlacesFeedId = keyof typeof INFO;

export const feedOf = (id: PlacesFeedId): Feed => new Feed({ id, ...INFO[id] });

/** A country's warnings from MeteoAlarm; `code` in lower case. */
export const meteoalarmFeed = (code: string, slug: string, service?: string): Feed =>
  new Feed({
    id: `warnings-${code}`,
    name: `MeteoAlarm ${slug}`,
    country: code.toUpperCase(),
    publisher: service ?? "the country's weather services",
    license: "CC BY 4.0 equivalent, with conditions",
    attribution: "EUMETNET MeteoAlarm",
    homepage: "https://meteoalarm.org/",
    provides: ["warnings"],
    pollIntervalS: 4 * MINUTE,
    maxAgeS: WARNINGS_MAX_AGE,
  });

/** Something that reads feeds. */
export interface FeedReader {
  feeds(): Feed[];
}

export const statusOf = (readers: Iterable<FeedReader>): FeedStatus[] =>
  [...readers].flatMap((r) => r.feeds().map((f) => f.status));

/** A feed that is asked only when someone looks, and how to ask it once. */
export interface OnDemand {
  feed: Feed;
  ask: () => Promise<unknown>;
}

/**
 * Asks each of the feeds once when nobody has for an hour: else one that broke overnight shows
 * only to the first person who looks, and "no success for a day" could just as well mean that
 * nobody looked.
 */
export async function askIdle(feeds: Iterable<OnDemand>, now = Date.now()): Promise<void> {
  for (const { feed, ask } of feeds)
    if (now - feed.attemptedAt >= IDLE * 1000) await feed.watch(ask).catch(() => {});
}
