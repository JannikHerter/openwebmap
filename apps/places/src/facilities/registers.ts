import type { Facility, Position } from "@openwebmap/shared";
import { madridResource, madridToilets, madridWater } from "./madrid.ts";

type Fields = Record<string, unknown>;
type Entry = Pick<Facility, "location" | "access" | "report"> & { key: string };
type Bounds = [number, number, number, number];
export interface Register {
  id: string;
  country: string;
  kind: Facility["kind"];
  publisher: string;
  license: string;
  credit: string;
  homepage: string;
  url: string;
  bounds: Bounds;
  duplicateM?: number;
  /** Paris publishes the date and expected length separately from its export. */
  catalog?: string;
  /** A catalogue with a rotating download URL and an exact byte count. */
  resource?: (body: string) => { url: string; size: number; dataAt: number };
  features?: (body: string) => unknown[];
  maxDataAgeDays?: number;
  entry: (fields: Fields, at: Position, date: string) => Entry | undefined;
}

const field = (x: unknown) =>
  typeof x === "string" && x.length <= 400 && !/[<>\u202a-\u202e\u2066-\u2069]/u.test(x)
    ? x.replace(/\s+/g, " ").trim()
    : "";
const line = (...parts: string[]) => parts.filter(Boolean).join(" · ");
const numberKey = (x: unknown) =>
  typeof x === "number" && Number.isSafeInteger(x) && x > 0 ? String(x) : "";
// Some ids are row numbers, reassigned after each export. Use the site instead.
const site = ([x, y]: Position) => `${x.toFixed(5)},${y.toFixed(5)}`;
const price = (x: unknown) =>
  typeof x === "number" && x >= 0 && x <= 10 ? `€${x.toFixed(2)}` : "";

function paris(
  dataset: string,
  publisher: string,
  kind: Facility["kind"],
  entry: Register["entry"],
): Register {
  const catalog = `https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/${dataset}`;
  return {
    id: `paris-${kind}`,
    country: "FR",
    kind,
    publisher,
    license: "ODbL 1.0",
    credit: `${publisher} (${dataset}, ODbL 1.0)`,
    homepage: `https://opendata.paris.fr/explore/dataset/${dataset}/`,
    catalog,
    url: `${catalog}/exports/json`,
    bounds: [2.2, 48.74, 2.49, 48.93],
    entry,
  };
}

function berlin(
  layer: string,
  publisher: string,
  kind: Facility["kind"],
  homepage: string,
  entry: Register["entry"],
): Register {
  return {
    id: `berlin-${kind}`,
    country: "DE",
    kind,
    publisher,
    license: "DL-DE-Zero-2.0",
    credit: `${publisher} (DL-DE-Zero-2.0)`,
    homepage: `https://daten.berlin.de/datensaetze/${homepage}`,
    url: `https://gdi.berlin.de/services/wfs/${layer}?service=WFS&version=2.0.0&request=GetFeature&typeNames=${layer}:${layer}&outputFormat=application/json&srsName=EPSG:4326&count=2000`,
    bounds: [13.08, 52.33, 13.77, 52.68],
    entry,
  };
}

function graz(csv: string) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (header !== "XCoord;YCoord;OBJECTID;NAME;ANSCHRIFT;PLZ;ORT;KATEGORIE;PHI;LAM")
    throw Error("Graz CSV columns changed");
  return lines.flatMap((line) => {
    const row = line.split(";");
    if (row.length !== 10 || line.includes('"')) return [];
    const p = Object.fromEntries(header.split(";").map((key, i) => [key, row[i]]));
    const decimal = (s: string) => (/^\d+,\d+$/.test(s) ? Number(s.replace(",", ".")) : NaN);
    return [
      {
        properties: p,
        geometry: { type: "Point", coordinates: [decimal(p.LAM ?? ""), decimal(p.PHI ?? "")] },
      },
    ];
  });
}

const fountains = "300051-0-fuentes";
const toilets = "300103-0-aseos-publicos-operativos";
function alreadyInstalled(start: string, date: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(start) &&
    start <= date &&
    Number.isFinite(Date.parse(start)) &&
    new Date(start).toISOString().slice(0, 10) === start
  );
}

const madrid = {
  country: "ES",
  publisher: "Ayuntamiento de Madrid",
  license: "CC BY 4.0",
  bounds: [-3.9, 40.3, -3.5, 40.61] as Bounds,
};

export const registers: Register[] = [
  {
    ...madrid,
    id: "madrid-drinking_water",
    kind: "drinking_water",
    credit:
      "Ayuntamiento de Madrid (Fuentes de agua para beber, datos filtrados y convertidos, CC BY 4.0)",
    homepage: `https://datos.madrid.es/dataset/${fountains}/information`,
    url: `https://datos.madrid.es/api/3/action/package_show?id=${fountains}`,
    resource: madridResource(fountains, fountains, "JSON"),
    features: madridWater,
    maxDataAgeDays: 2,
    entry(p, _, date) {
      const key = field(p.ID);
      if (
        !/^\d+$/.test(key) ||
        p.DESC_CLASIFICACION !== "Fuentes de beber" ||
        p.SISTEMA_COORD !== "ETRS89" ||
        (p.USO !== "PERSONAS" && p.USO !== "PERSONAS_Y_MASCOTAS") ||
        (p.UBICACION !== "VP" && p.UBICACION !== "ZV") ||
        (p.FECHA_INSTALACION != null &&
          !alreadyInstalled(field(p.FECHA_INSTALACION).slice(0, 10), date)) ||
        (p.ESTADO !== "OPERATIVO" &&
          p.ESTADO !== "CERRADA_TEMPORALMENT" &&
          p.ESTADO !== "FUERA_DE_SERVICIO")
      )
        return;
      const street = field(p.NOM_VIA);
      const type = field(p.TIPO_VIA);
      const address = street
        ? [
            street.toUpperCase().startsWith(type.toUpperCase()) ? "" : type,
            street,
            field(p.NUM_VIA),
          ]
            .filter(Boolean)
            .join(" ")
        : "";
      const detail = field(p.DIRECCION_AUX);
      const location = line(address, detail) || field(p.BARRIO);
      return {
        key,
        location,
        access: line(
          p.ESTADO === "CERRADA_TEMPORALMENT" ? "Cierre temporal" : "",
          p.UBICACION === "ZV" || /parque|jard[ií]n|vallado/i.test(location)
            ? "El acceso puede depender del horario del recinto"
            : "",
          p.USO === "PERSONAS_Y_MASCOTAS" ? "Personas y mascotas" : "",
        ),
        report: { date, working: p.ESTADO === "OPERATIVO" },
      };
    },
  },
  {
    ...madrid,
    id: "madrid-toilets",
    kind: "toilets",
    credit:
      "Ayuntamiento de Madrid (Aseos públicos fijos con publicidad, datos filtrados y convertidos, CC BY 4.0)",
    homepage: `https://datos.madrid.es/dataset/${toilets}/information`,
    url: `https://datos.madrid.es/api/3/action/package_show?id=${toilets}`,
    resource: madridResource(toilets, "300103-3-aseos-publicos-operativos-csv", "CSV"),
    features: madridToilets,
    maxDataAgeDays: 90,
    entry(p, _, date) {
      const key = field(p.code);
      const name = field(p.name).replace(/,$/, "");
      const start = field(p.commissioned).split("/").reverse().join("-");
      if (!/^\d{6}ASW?$/.test(key) || !name || !alreadyInstalled(start, date)) return;
      const location = line(name, field(p.detail));
      return {
        key,
        location,
        access: line(
          "Gratuito · Uso temporizado · Diseño universal · Cambiador de bebés",
          /parque|jard[ií]n/i.test(location)
            ? "El acceso puede depender del horario del recinto"
            : "",
        ),
      };
    },
  },
  paris("fontaines-a-boire", "Eau de Paris", "drinking_water", (p, _, date) => {
    if (!/^\d+$/.test(field(p.gid)) || (p.dispo !== "OUI" && p.dispo !== "NON")) return;
    if (p.dispo === "OUI" && (p.debut_ind || p.fin_ind || p.motif_ind)) return;
    return {
      key: field(p.gid),
      location: field(p.voie),
      access: field(p.motif_ind),
      report: { date, working: p.dispo === "OUI" },
    };
  }),
  paris("sanisettesparis", "Ville de Paris", "toilets", (p, at, date) => {
    if (
      !["Sanisette", "WC"].includes(field(p.type)) ||
      (p.statut !== "En service" && p.statut !== "Hors service")
    )
      return;
    const hours = field(p.horaire);
    // Some clock intervals in the register last only a minute.
    const interval = /^([01]\d|2[0-3])h([0-5]\d)\s*-\s*([01]\d|2[0-3])h([0-5]\d)$/.exec(hours);
    if (interval) {
      const minutes =
        (Number(interval[3]) - Number(interval[1])) * 60 +
        Number(interval[4]) -
        Number(interval[2]);
      if ((minutes + 1440) % 1440 <= 60) return;
    } else if (hours !== "Horaires du parc" && hours !== "24/24h") return;
    return {
      key: site(at),
      location: field(p.adresse),
      access: line(
        hours,
        p.acces_pmr === "Oui" ? "Accès PMR" : p.acces_pmr === "Non" ? "Sans accès PMR" : "",
        p.relais_bebe === "Oui" ? "Relais bébé" : "",
      ),
      report: { date, working: p.statut === "En service" },
    };
  }),
  berlin("toiletten", "SenMVKU Berlin", "toilets", "offentliche-toiletten-wfs-ad2c0c24", (p) => {
    const type = field(p.kategorie),
      hours = field(p.oeffnungszeiten);
    if (
      ![
        "Berliner",
        "Bestand im ToiV",
        "im Straßenland",
        "Im Straßenland",
        "Park oder autarke",
        "öffentliches Gebäude",
        "Kooperationstoilette",
        "WC in Bahnhof",
        "WC in Gebäude",
        "Sanitärcontainer",
        "Forsten",
      ].includes(type) ||
      !hours ||
      p.symbol === "Pissoir" ||
      /schlüssel|außer Betrieb|gesperrt/i.test(hours)
    )
      return;
    const location = field(p.standort);
    const access = line(
      type,
      hours,
      price(p.nutzungsentgelt),
      field(p.zahlungsart),
      p.barrierefrei === "ja"
        ? "Barrierefrei"
        : p.barrierefrei === "nein"
          ? "Nicht barrierefrei"
          : p.barrierefrei === "zum Teil"
            ? "Teilweise barrierefrei"
            : "",
      p.wickeltisch === "ja" ? "Wickeltisch" : "",
    );
    return { key: numberKey(p.fid), location, access };
  }),
  berlin(
    "trinkwasserbrunnen",
    "Berliner Wasserbetriebe",
    "drinking_water",
    "trinkwasserbrunnen-wfs-47dba2c3",
    (p) => {
      if (
        p.einschraenkungen !== null ||
        !field(p.informationen).startsWith("Betriebszeit: Mai bis Oktober")
      )
        return;
      return { key: numberKey(p.nummer), location: field(p.standort), access: "Mai – Oktober" };
    },
  ),
  {
    id: "rivm-water",
    country: "NL",
    kind: "drinking_water",
    publisher: "Drinkwaterkaart.nl via RIVM",
    license: "CC0 1.0",
    credit: "Drinkwaterkaart.nl / RIVM (CC0 1.0)",
    homepage:
      "https://datacatalogus.rivm.nl/dataset.xhtml?persistentId=doi:10.21945/BBC9E2D1-01B7-4942-B3D0-5C9F23A8FEC7",
    url: "https://data.rivm.nl/geo/alo/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=alo:rivm_drinkwaterkranen_actueel&outputFormat=application/json&srsName=EPSG:4326&count=8000",
    bounds: [3.35, 50.74, 7.23, 53.56],
    entry(p, at) {
      const location = field(p.beschrijvi);
      if (
        !numberKey(p.ogc_fid) ||
        !["Regulier, 24-7 open", "Alleen overdag bereikbaar"].includes(field(p.type)) ||
        /priv[eé]|voordeur|sleutel|tuin betreden|klanten|alleen|niet |let op|storing|kapot|defect|verwijderd|gesloten|buiten gebruik|seizoen|winter\b|zomer\b/i.test(
          location,
        )
      )
        return;
      return {
        key: site(at),
        location,
        access: p.type === "Alleen overdag bereikbaar" ? "Alleen overdag bereikbaar" : "",
      };
    },
  },
  {
    id: "amsterdam-toilets",
    country: "NL",
    kind: "toilets",
    publisher: "Gemeente Amsterdam",
    license: "Maps Data Amsterdam",
    credit: "Gemeente Amsterdam (origineel gratis bij de gemeente, Maps Data Amsterdam)",
    homepage: "https://maps.amsterdam.nl/open_geodata/?k=240",
    url: "https://maps.amsterdam.nl/open_geodata/geojson_lnglat.php?KAARTLAAG=OPENBARE_TOILETTEN&THEMA=openbare_toiletten",
    bounds: [4.7, 52.26, 5.1, 52.46],
    entry(p, at) {
      const hours = field(p.Openingstijden),
        description = field(p.Omschrijving);
      if (
        !["OPENBAAR", "TOEGANG"].includes(field(p.SELECTIE)) ||
        !/^Openbaar toilet(, rolstoeltoegankelijk)?$/.test(field(p.Soort)) ||
        !hours ||
        /volgen|verplaatsing|evenement|pierenbadje|mooi weer|http|parkeer|alleen/i.test(
          `${hours} ${description}`,
        )
      )
        return;
      return {
        key: site(at),
        location: description || field(p.Soort),
        access: line(
          field(p.Dagen_geopend),
          hours,
          price(p.Prijs_per_gebruik),
          p.SELECTIE === "TOEGANG" ? "Rolstoeltoegankelijk" : "",
        ),
      };
    },
  },
  {
    id: "graz-toilets",
    features: graz,
    duplicateM: 80,
    country: "AT",
    kind: "toilets",
    publisher: "Stadt Graz",
    license: "CC BY 4.0",
    credit: "Stadt Graz (Öffentliche WC-Anlagen Graz, bearbeitet, CC BY 4.0)",
    homepage: "https://www.data.gv.at/datasets/oeffentliche-wc-anlagen-graz",
    url: "https://geodaten.graz.at/webshare/OGD/Kategorien/Bevoelkerung_Gesellschaft/CSV/Oeffentliche_WC_Anlagen_Graz.csv",
    bounds: [15.34, 46.99, 15.56, 47.15],
    entry(p, at) {
      const location = field(p.NAME);
      if (
        p.ORT !== "Graz" ||
        p.KATEGORIE !== "Öffentliche WC Anlagen" ||
        !/^\d+$/.test(field(p.OBJECTID)) ||
        /Behinderten|Euro.?key|Friedhof/i.test(location)
      )
        return;
      return { key: site(at), location, access: "Saisonale Öffnungszeiten" };
    },
  },
];
