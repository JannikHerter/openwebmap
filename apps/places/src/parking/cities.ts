import { weekHour } from "@openwebmap/shared/week";
import { childrenOf, parseXml, textOf, type XmlNode } from "@openwebmap/shared/xml";
import { european, instant, integer, local, type ParkingFeed, type Reading } from "./readings.ts";

interface Point {
  lon: number;
  lat: number;
}

interface Bordeaux {
  gid: string;
  nom: string;
  geo_point_2d: Point;
  connecte: number;
  etat: string;
  ta_type: string;
  total: number;
  libres: number;
  mdate: string;
}

const bordeaux: ParkingFeed = {
  id: "bordeaux",
  country: "FR",
  publisher: "Bordeaux Métropole",
  license: "Licence Ouverte 2.0",
  homepage: "https://opendata.bordeaux-metropole.fr/explore/dataset/st_park_p/",
  bounds: [-0.85, 44.7, -0.35, 45.05],
  async load(read) {
    // More than the records API's 100 rows. Disconnected counters can retain old values.
    const rows = await read.json<Bordeaux[]>(
      "https://opendata.bordeaux-metropole.fr/api/explore/v2.1/catalog/datasets/st_park_p/exports/json",
    );
    return rows
      .filter(
        (r) =>
          r?.connecte === 1 &&
          r.geo_point_2d &&
          ["PAYANT_TARIF_HORAIRE", "PAYANT_TARIF_PARC_RELAIS", "GRATUIT"].includes(r.ta_type) &&
          (r.etat === "LIBRE" || (r.etat === "COMPLET" && r.libres === 0)),
      )
      .map((r) => ({
        id: r.gid,
        name: r.nom,
        lat: r.geo_point_2d.lat,
        lon: r.geo_point_2d.lon,
        capacity: r.total,
        free: r.libres,
        at: instant(r.mdate),
      }));
  },
};

interface Basel {
  id: string;
  title: string;
  geo_point_2d: Point;
  status: string;
  published: string;
  free: number;
  total: number;
}

const basel: ParkingFeed = {
  id: "basel",
  country: "CH",
  publisher: "Parkhäuser Basel-Stadt",
  license: "CC BY 4.0",
  homepage: "https://data.bs.ch/explore/dataset/100088/",
  bounds: [7.5, 47.5, 7.7, 47.65],
  async load(read) {
    const rows = await read.json<Basel[]>(
      "https://data.bs.ch/api/explore/v2.1/catalog/datasets/100088/exports/json",
    );
    return rows
      .filter((r) => r?.status === "offen" && r.geo_point_2d)
      .map((r) => ({
        id: r.id,
        name: r.title,
        lat: r.geo_point_2d.lat,
        lon: r.geo_point_2d.lon,
        capacity: r.total,
        free: r.free,
        at: instant(r.published),
      }));
  },
};

const turin: ParkingFeed = {
  id: "turin",
  country: "IT",
  publisher: "Città di Torino / 5T srl",
  license: "IODL 2.0",
  homepage: "https://www.muoversiatorino.it/it/open-data/",
  bounds: [7.45, 44.9, 7.9, 45.25],
  async load(read) {
    const root = parseXml(await read.text("https://opendata.5t.torino.it/get_pk")).children[0];
    if (root?.name !== "traffic_data") return [];
    const at = instant(root.attrs.end_time);
    const out: Reading[] = [];
    for (const { attrs: p } of childrenOf(root, "PK_data")) {
      if (p.status !== "1" || !p.Name || /\b(?:camper|bus|autobus)\b/i.test(p.Name)) continue;
      out.push({
        id: integer(p.ID),
        name: p.Name,
        lon: Number(p.lng),
        lat: Number(p.lat),
        capacity: integer(p.Total),
        free: integer(p.Free),
        at,
      });
    }
    return out;
  },
};

interface Bologna {
  guid: string;
  parcheggio: string;
  coordinate: Point;
  data: string;
  posti_liberi: number;
  posti_occupati: number;
  posti_totali: number;
}

const bologna: ParkingFeed = {
  id: "bologna",
  country: "IT",
  publisher: "Comune di Bologna - Innovazione Digitale e Dati",
  license: "CC BY 4.0",
  homepage: "https://opendata.comune.bologna.it/explore/dataset/disponibilita-parcheggi-vigente/",
  bounds: [11.2, 44.4, 11.5, 44.6],
  minutes: 10,
  maxAgeMinutes: 25,
  async load(read) {
    const rows = await read.json<Bologna[]>(
      "https://opendata.comune.bologna.it/api/explore/v2.1/catalog/datasets/disponibilita-parcheggi-vigente/exports/json",
    );
    // The archive jumps from 01:59 to 03:09 on 29 March 2026 despite the +00:00 suffix.
    return rows
      .filter(
        (r) =>
          r?.coordinate &&
          Number.isSafeInteger(r.posti_occupati) &&
          r.posti_liberi + r.posti_occupati === r.posti_totali &&
          typeof r.data === "string" &&
          r.data.endsWith("+00:00"),
      )
      .map((r) => ({
        id: r.guid,
        name: r.parcheggio,
        lat: r.coordinate.lat,
        lon: r.coordinate.lon,
        capacity: r.posti_totali,
        free: r.posti_liberi,
        at: local(r.data.slice(0, -6), "Europe/Rome"),
      }));
  },
};

interface Cork {
  identifier: number;
  name: string;
  longitude: number;
  latitude: number;
  spaces: number;
  free_spaces: number;
  date: string;
  opening_times: string;
}

/** Cork counts even before opening. Only accept the schedules the council publishes. */
function corkClosing(hours: string, at: number): number {
  if (hours === "24/7") return Infinity;
  if (!Number.isFinite(at) || typeof hours !== "string") return 0;
  const { date, day } = weekHour(at, "Europe/Dublin");
  for (const part of hours.split(",")) {
    const match = /^(Monday - Saturday|Sunday) (\d\d)[.:](\d\d)\s*-\s*(\d\d)[.:](\d\d)$/.exec(
      part.trim(),
    );
    if (!match || (match[1] === "Sunday") !== (day === 6)) continue;
    const opens = local(`${date}T${match[2]}:${match[3]}`, "Europe/Dublin");
    const end = `${match[4]}:${match[5]}`;
    if (at >= opens) return local(`${date}T${end === "00:00" ? "23:59:59" : end}`, "Europe/Dublin");
  }
  return 0;
}

const cork: ParkingFeed = {
  id: "cork",
  country: "IE",
  publisher: "Cork City Council",
  license: "CC BY 4.0",
  homepage: "https://data.corkcity.ie/dataset/parking",
  bounds: [-8.6, 51.8, -8.3, 52],
  async load(read) {
    const { result } = await read.json<{ result: { records: Cork[] } }>(
      "https://data.corkcity.ie/api/3/action/datastore_search?resource_id=f4677dac-bb30-412e-95a8-d3c22134e3c0&limit=100",
    );
    return result.records.map((r) => {
      const at = local(r.date, "Europe/Dublin");
      return {
        id: r.identifier,
        name: r.name,
        lon: r.longitude,
        lat: r.latitude,
        free: r.free_spaces,
        capacity: r.spaces,
        at,
        until: corkClosing(r.opening_times, at),
      };
    });
  },
};

interface Points<T> {
  features: { geometry: { type: string; coordinates: [number, number] }; properties: T }[];
}

interface Salzburg {
  ID: number;
  BEZEICHNUNG: string;
  FREIE_PLAETZE_STATUS: number;
  FREIE_PLAETZE: string;
  BELEGUNG_AKTUALISIERT: string;
  DATENQUELLE_NAME: string;
}

const salzburg: ParkingFeed = {
  id: "salzburg",
  country: "AT",
  publisher: "Stadt Salzburg – Parkplätze in der Stadt Salzburg",
  license: "CC BY 3.0 AT",
  homepage: "https://www.data.gv.at/katalog/datasets/9087fe9a-1dd4-49a1-98b4-8a8c659eb64f",
  bounds: [12.9, 47.7, 13.2, 47.9],
  async load(read) {
    const { features } = await read.json<Points<Salzburg>>(
      "https://data.stadt-salzburg.at/geodaten/wfs?service=WFS&version=1.1.0&request=GetFeature&srsName=urn:x-ogc:def:crs:EPSG:4326&outputFormat=application/json&typeName=ogdsbg:parkplatz",
    );
    const out: Reading[] = [];
    for (const { geometry, properties: p } of features) {
      if (
        geometry?.type !== "Point" ||
        ![1, 2].includes(p?.FREIE_PLAETZE_STATUS) ||
        typeof p.BELEGUNG_AKTUALISIERT !== "string" ||
        typeof p.DATENQUELLE_NAME !== "string"
      )
        continue;
      const [lon, lat] = geometry.coordinates;
      // Rounded percentages cannot tell us the garage's capacity.
      const free = integer(/^(\d+) \((?:100|\d{1,2})%\)$/.exec(p.FREIE_PLAETZE)?.[1]);
      out.push({
        id: p.ID,
        name: p.BEZEICHNUNG,
        lon,
        lat,
        free,
        capacity: "unknown",
        at: european(p.BELEGUNG_AKTUALISIERT, "Europe/Vienna"),
        credit: `${salzburg.publisher} / ${p.DATENQUELLE_NAME.slice(0, 80)}`,
      });
    }
    return out;
  },
};

interface Valencia {
  nombre: string;
  id_aparcamiento: number;
  plazastota: number;
  plazaslibr: number;
  ultima_mod: number;
}

const valencia: ParkingFeed = {
  id: "valencia",
  country: "ES",
  publisher: "Ajuntament de València - Dades Obertes",
  license: "CC BY 4.0",
  homepage: "https://opendata.vlci.valencia.es/es/dataset/parkings",
  bounds: [-0.5, 39.35, -0.25, 39.6],
  async load(read) {
    const { features } = await read.json<Points<Valencia>>(
      "https://geoportal.valencia.es/server/rest/services/OPENDATA/Trafico/MapServer/194/query?where=1=1&outFields=*&f=geojson",
    );
    return features
      .filter((r) => r?.geometry?.type === "Point" && r.properties)
      .map(
        ({
          geometry: {
            coordinates: [lon, lat],
          },
          properties: p,
        }) => ({
          id: p.id_aparcamiento,
          name: p.nombre,
          lon,
          lat,
          free: p.plazaslibr,
          capacity: p.plazastota,
          at: p.ultima_mod,
        }),
      );
  },
};

interface Rijeka {
  parking_name: string;
  category: string;
  parking_data: {
    parking_id: number;
    kapacitet: number;
    slobodno: number;
    live_status: boolean;
    status_sustava: string;
    lokacija: { lat: number; lng: number };
    last_update_date: string;
    last_update_time: string;
  };
}

const rijeka: ParkingFeed = {
  id: "rijeka",
  country: "HR",
  publisher: "Grad Rijeka / Rijeka plus d.o.o.",
  license: "CC BY 4.0",
  homepage: "https://data.gov.hr/ckan/hr/dataset/slobodna-parkirna-mjesta-trenutni-uvid",
  bounds: [14.25, 45.25, 14.55, 45.45],
  minutes: 10,
  maxAgeMinutes: 25,
  async load(read) {
    const rows = await read.json<Rijeka[]>(
      "https://www.rijeka-plus.hr/wp-json/restAPI/v1/parkingAPI/",
    );
    return rows
      .filter(
        (r) =>
          r?.category === "Garaže i zatvorena parkirališta" &&
          r.parking_data?.live_status === true &&
          r.parking_data.status_sustava === "OK" &&
          r.parking_data.lokacija,
      )
      .map(({ parking_name: name, parking_data: p }) => ({
        id: p.parking_id,
        name,
        lon: p.lokacija.lng,
        lat: p.lokacija.lat,
        free: p.slobodno,
        capacity: p.kapacitet,
        at: european(`${p.last_update_date} ${p.last_update_time}`, "Europe/Zagreb"),
      }));
  },
};

interface Stavanger {
  Sted: string;
  Latitude: string;
  Longitude: string;
  Dato: string;
  Klokkeslett: string;
  Antall_ledige_plasser: string;
}

const stavanger: ParkingFeed = {
  id: "stavanger",
  country: "NO",
  publisher: "Opencom.no / Stavanger kommune",
  license: "NLOD 2.0",
  homepage: "https://opencom.no/nb_NO/dataset/stavanger-parkering",
  bounds: [5.5, 58.8, 5.9, 59.1],
  async load(read) {
    const rows = await read.json<Stavanger[]>(
      "https://opencom.no/dataset/36ceda99-bbc3-4909-bc52-b05a6d634b3f/resource/d1bdc6eb-9b49-4f24-89c2-ab9f5ce2acce/download/parking.json",
    );
    return rows
      .filter((r) => typeof r?.Sted === "string")
      .map((r) => ({
        id: r.Sted.trim().toLowerCase().replaceAll(" ", "-"),
        name: r.Sted,
        lon: Number(r.Longitude),
        lat: Number(r.Latitude),
        capacity: "unknown" as const,
        free: integer(r.Antall_ledige_plasser),
        at: european(`${r.Dato} ${r.Klokkeslett}`, "Europe/Oslo"),
      }));
  },
};

const child = (node: XmlNode | undefined, name: string) =>
  node?.children.find((c) => c.name === name);

const hamburg: ParkingFeed = {
  id: "hamburg",
  maxAgeMinutes: 30,
  country: "DE",
  publisher: "Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende",
  license: "dl-de/by-2-0",
  homepage: "https://suche.transparenz.hamburg.de/dataset/parkhaeuser-hamburg17",
  bounds: [9.7, 53.35, 10.35, 53.8],
  async load(read) {
    // WFS 2.0 returns EPSG:4326 in latitude, longitude order. numberReturned says 0 even with members.
    const xml = await read.text(
      "https://geodienste.hamburg.de/wfs_parkhaeuser?service=WFS&version=2.0.0&request=GetFeature&typeNames=de.hh.up:parkhaeuser&srsName=urn:ogc:def:crs:EPSG::4326",
    );
    const root = child(parseXml(xml), "FeatureCollection");
    const out: Reading[] = [];
    for (const member of root ? childrenOf(root, "member") : []) {
      const p = child(member, "parkhaeuser");
      if (!p || textOf(p, "status") !== "frei" || !p.attrs.id) continue;
      const point = child(child(p, "position"), "Point");
      if (point?.attrs.srsName !== "urn:ogc:def:crs:EPSG::4326") continue;
      const [y, x] = (textOf(point, "pos") ?? "").split(/\s+/);
      out.push({
        id: p.attrs.id,
        name: textOf(p, "name") ?? "",
        lat: Number(y),
        lon: Number(x),
        capacity: integer(textOf(p, "gesamt")),
        free: integer(textOf(p, "frei")),
        at: european(textOf(p, "received") ?? "", "Europe/Berlin"),
      });
    }
    return out;
  },
};

const gdynia: ParkingFeed = {
  id: "gdynia",
  country: "PL",
  publisher: "ZDiZ / Zarząd Dróg Miejskich w Gdyni",
  license: "CC BY 4.0",
  homepage: "https://otwartedane.gdynia.pl/pl/dataset/aktualne-dostepne-wolne-miejsca-parkingowe",
  bounds: [18.35, 54.4, 18.65, 54.65],
  async load(read) {
    const xml = await read.text("https://api.zdiz.gdynia.pl/ri/datex2/parkings");
    const publication = child(child(parseXml(xml), "d2LogicalModel"), "payloadPublication");
    const header = child(publication, "headerInformation");
    const table = child(publication, "parkingTable");
    if (!table || !header || textOf(header, "informationStatus") !== "real") return [];
    const out: Reading[] = [];
    for (const p of childrenOf(table, "parkingRecord")) {
      const point = child(
        child(child(p, "parkingLocation"), "pointByCoordinates"),
        "pointCoordinates",
      );
      const names = child(child(p, "parkingName"), "values");
      // This city's catalogue defines the field as vacancies. Zero can also mean no reading.
      const free = integer(textOf(p, "parkingNumberOfSpaces"));
      if (!point || !names || !free) continue;
      const lat = Number(textOf(point, "latitude")),
        lon = Number(textOf(point, "longitude"));
      out.push({
        id: `${lat}-${lon}`,
        name: textOf(names, "value") ?? "",
        lat,
        lon,
        free,
        capacity: "unknown",
        at: local(textOf(p, "parkingRecordVersionTime") ?? "", "Europe/Warsaw"),
      });
    }
    return out;
  },
};

interface Star {
  idparc: string;
  nom: string;
  coordonnees: Point;
  lastupdate: string;
  etatouverture: string;
  etatremplissage: string;
  capacitesoliste: number;
  jrdinfosoliste: number;
}

const star: ParkingFeed = {
  id: "star",
  country: "FR",
  publisher: "STAR – Keolis Rennes",
  license: "ODbL 1.0",
  homepage: "https://data.explore.star.fr/explore/dataset/tco-parcsrelais-star-etat-tr/",
  bounds: [-1.85, 47.95, -1.5, 48.25],
  async load(read) {
    const rows = await read.json<Star[]>(
      "https://data.explore.star.fr/api/explore/v2.1/catalog/datasets/tco-parcsrelais-star-etat-tr/exports/json",
    );
    if (rows.length && rows.every((r) => r?.etatouverture === "FERME"))
      return { closedAt: Math.min(...rows.map((r) => instant(r.lastupdate))) };
    // The entrance sign has separate counters. Even a zero carpool quota can show vacancies.
    return rows
      .filter(
        (r) =>
          r?.etatouverture === "OUVERT" &&
          r.coordonnees &&
          typeof r.nom === "string" &&
          r.nom.trim() &&
          (r.etatremplissage === "LIBRE" ||
            (r.etatremplissage === "COMPLET" && r.jrdinfosoliste === 0)),
      )
      .map((r) => ({
        id: r.idparc,
        name: `P+R ${r.nom}`,
        standardSpacesFor: "STAR",
        lon: r.coordonnees.lon,
        lat: r.coordonnees.lat,
        capacity: r.capacitesoliste,
        free: r.jrdinfosoliste,
        at: instant(r.lastupdate),
      }));
  },
};

interface Strasbourg {
  ident: number;
  nom_parking: string;
  position: Point;
  ts: string;
  etat: number;
  infousager: string;
  total: number;
  libre: number;
  parking_relais: string;
}

const strasbourg: ParkingFeed = {
  id: "strasbourg",
  country: "FR",
  publisher: "Eurométropole de Strasbourg",
  license: "Licence Ouverte 1.0",
  homepage: "https://data.strasbourg.eu/explore/dataset/occupation-parkings-temps-reel/",
  bounds: [7.6, 48.45, 7.9, 48.75],
  maxAgeMinutes: 20,
  async load(read) {
    const rows = await read.json<Strasbourg[]>(
      "https://data.strasbourg.eu/api/explore/v2.1/catalog/datasets/occupation-parkings-temps-reel/exports/json",
    );
    const out: Reading[] = [];
    for (const r of rows) {
      // 0 = unavailable, 2 = closed. Both can still carry plausible counts.
      if (
        !(r?.etat === 1 || (r?.etat === 3 && r.libre === 0)) ||
        !r.position ||
        typeof r.nom_parking !== "string" ||
        !r.nom_parking.trim() ||
        !Number.isSafeInteger(r.libre) ||
        r.libre < 0 ||
        r.libre > r.total ||
        typeof r.ts !== "string" ||
        !r.ts.endsWith("+00:00")
      )
        continue;
      out.push({
        id: r.ident,
        name:
          r.parking_relais === "oui" ? r.nom_parking.replace(/^Parking /, "P+R ") : r.nom_parking,
        lon: r.position.lon,
        lat: r.position.lat,
        capacity: r.total,
        // The sign can already say full when a few spaces are left.
        free: r.infousager === "COMPLET" ? 0 : r.libre,
        // The portal labels SIRAC's Paris wall clock as UTC (see parking.md).
        at: local(r.ts.slice(0, -6), "Europe/Paris"),
      });
    }
    return out;
  },
};

interface Nantes {
  grp_identifiant: number;
  grp_nom: string;
  grp_statut: number;
  grp_disponible: number;
  grp_exploitation: number;
  grp_complet: number;
  grp_horodatage: string;
  location: Point;
}

const nantes: ParkingFeed = {
  id: "nantes",
  country: "FR",
  publisher: "Nantes Métropole",
  license: "ODbL 1.0",
  homepage:
    "https://data.nantesmetropole.fr/explore/dataset/244400404_parkings-publics-nantes-disponibilites/",
  bounds: [-1.75, 47.1, -1.35, 47.4],
  async load(read) {
    const rows = await read.json<Nantes[]>(
      "https://data.nantesmetropole.fr/api/explore/v2.1/catalog/datasets/244400404_parkings-publics-nantes-disponibilites/exports/json",
    );
    // 2 = subscribers only. The operator signs full even before the last space is gone.
    return rows
      .filter(
        (r) =>
          r?.grp_statut === 5 &&
          r.location &&
          Number.isSafeInteger(r.grp_complet) &&
          r.grp_complet >= 0 &&
          Number.isSafeInteger(r.grp_disponible) &&
          r.grp_disponible >= 0 &&
          r.grp_disponible <= r.grp_exploitation &&
          r.grp_complet <= r.grp_exploitation,
      )
      .map((r) => ({
        id: r.grp_identifiant,
        name: r.grp_nom,
        lon: r.location.lon,
        lat: r.location.lat,
        capacity: r.grp_exploitation,
        free: r.grp_disponible <= r.grp_complet ? 0 : r.grp_disponible,
        at: instant(r.grp_horodatage),
      }));
  },
};

export const cities = [
  bordeaux,
  basel,
  turin,
  bologna,
  cork,
  salzburg,
  valencia,
  rijeka,
  stavanger,
  hamburg,
  gdynia,
  nantes,
  star,
  strasbourg,
];
