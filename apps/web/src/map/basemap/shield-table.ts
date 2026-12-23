/**
 * The road number signs of Europe, one row per country (docs/map-style.md#road-shields has the
 * sources in words). A new country, or a colour that turned out wrong, is a change to its row:
 * the shields' own tiles (shield-values.ts) and the Android app's offline shields
 * (scripts/native-shields.ts) are both made from this table. Not part of the web app.
 *
 * Only what a source says gets a colour. Every other number keeps the neutral shield (`white`),
 * and so does every country without a row.
 */
import { NEUTRAL, type ShieldRow } from "./shields.ts";

/** Licence CC0 1.0. Only the colours: the shapes are our own. */
const AMERICANA =
  "https://github.com/osm-americana/openstreetmap-americana/blob/main/src/js/shield_defs.js";
const wiki = (page: string, lang = "en") => `https://${lang}.wikipedia.org/wiki/${page}`;

/** For numbers whose sign we don't know: neutral, from the zoom of the road's class. */
const BY_CLASS = NEUTRAL.rules;

const GREAT_BRITAIN: ShieldRow = {
  rules: [
    ["M", "blue", 6],
    // "A1(M)"
    ["A", "blue", 6, { road: "motorway" }],
    ["A", "green-gold", 9, { road: "trunk" }],
    ["A", "outlined", 9],
    ["B", "outlined", 11],
  ],
  // the signs don't have them
  e: "none",
  source: [wiki("Great_Britain_road_numbering_scheme"), AMERICANA],
};

const FRANCE: ShieldRow = {
  rules: [
    ["A", "red", 6],
    ["N", "red", 9],
    // the former national roads are primary roads
    ["D", "yellow", 9, { road: "trunk primary" }],
    ["D", "yellow", 11, { road: "secondary" }],
    ["D", "yellow", 13],
    ["M", "blue", 9, { road: "trunk primary" }],
    ["M", "blue", 11, { road: "secondary" }],
    ["M", "blue", 13],
    ["C", "outlined", 13],
  ],
  source: [AMERICANA, wiki("Roads_in_France")],
};

const SWITZERLAND: ShieldRow = {
  rules: [
    ["A", "red-hex", 6],
    ["", "blue", 9],
  ],
  // Signalisationsverordnung Art. 56: signs 4.56 (E numbers), 4.57 (main roads), 4.58 (motorways)
  source: [
    "https://www.police.be.ch/content/dam/police/dokumente/police-be-ch/d/sicherheitsunternehmen/signalisationsverordnung-de.pdf",
  ],
};

const ITALY: ShieldRow = {
  rules: [
    ["A", "green-cut", 6],
    ["SS", "blue", 9],
    ["SP", "blue", 9, { road: "trunk primary" }],
    ["SP", "blue", 11, { road: "secondary" }],
    ["SP", "blue", 13],
    ["SR", "white", 9, { road: "trunk primary" }],
    ["SR", "white", 11],
  ],
  // figures II 257 to 259: motorways, state roads, provincial roads
  source: [AMERICANA, wiki("Road_signs_in_Italy")],
  unsourced: "SR",
};

export const SHIELD_TABLE: Readonly<Record<string, ShieldRow>> = {
  al: {
    rules: [["A", "green-cut", 6], ["SH", "white", 9], ...BY_CLASS],
    source: [AMERICANA],
    unsourced: "SH",
  },
  at: {
    rules: [
      ["A S", "blue", 6],
      // "Straße mit Vorrang" and "ohne Vorrang" (StVO § 53 Abs. 1 Z 19 and 21)
      ["B", "blue", 9],
      ["L", "outlined", 11],
    ],
    source: [
      "https://www.ris.bka.gv.at/GeltendeFassung.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10011336",
      AMERICANA,
    ],
  },
  ba: {
    rules: [
      ["A", "green", 6],
      ["M", "blue", 9],
      ["R", "white", 11],
    ],
    hyphen: true,
    source: [AMERICANA],
    unsourced: "R",
  },
  be: {
    rules: [
      ["A", "outlined", 6],
      // N1–N99 are national roads
      ["N", "blue", 9, { digits: 2 }],
      ["N", "blue", 11],
      ["R B", "outlined", 11],
    ],
    e: "first",
    source: [AMERICANA, wiki("Road_signs_in_Belgium")],
  },
  bg: {
    // both scripts
    rules: [
      ["A А", "green", 6],
      ["", "blue", 9, { digits: 2 }],
      ["", "blue", 11],
    ],
    source: [AMERICANA],
  },
  by: {
    // Cyrillic, as on the signs
    rules: [
      ["М M", "red", 6],
      ["Р P", "red", 9],
      ["Н H", "white", 11, { road: "trunk primary secondary" }],
    ],
    hyphen: true,
    source: [AMERICANA],
    unsourced: "Н",
  },
  ch: SWITZERLAND,
  cy: {
    rules: [
      ["A", "gold-hex", 6],
      ["B", "blue-gold", 9],
      ["E F", "blue-gold", 11],
    ],
    // "E" is a class of the country's own here
    e: "none",
    source: [AMERICANA, wiki("Road_signs_in_Cyprus")],
  },
  cz: {
    rules: [
      ["D", "red", 6],
      ["", "blue", 9, { digits: 2 }],
      ["", "blue", 11],
    ],
    source: [AMERICANA, wiki("Straßensystem_in_Tschechien", "de")],
  },
  de: {
    // Zeichen 405 and 406. L and K have no number signs. In the Augsburg district the
    // Kreisstraßen start with "A" too.
    rules: [
      ["A", "blue-hex", 6, { road: "motorway trunk" }],
      ["B", "yellow", 9],
      ["L S St", "white", 11],
    ],
    source: ["https://www.gesetze-im-internet.de/stvo_2013/anlage_3.html"],
    unsourced: "L, St, S, K",
  },
  dk: {
    rules: [
      ["", "yellow", 9, { digits: 2 }],
      ["", "outlined", 9, { digits: 3, road: "trunk primary" }],
      ["", "outlined", 11, { digits: 3 }],
      ["O", "white", 11],
    ],
    source: ["https://www.retsinformation.dk/eli/lta/2023/425"],
    unsourced: "O",
  },
  ee: {
    // signs 652a and 652b
    rules: [
      ["", "red", 9, { digits: 2, road: "motorway trunk primary" }],
      ["", "yellow", 11, { digits: 2 }],
      ...BY_CLASS,
    ],
    source: [AMERICANA, wiki("Road_signs_in_Estonia")],
    unsourced: "3 and more digits",
  },
  es: {
    rules: [
      ["*", "blue", 6, { road: "motorway" }],
      ["N", "red", 9],
      // orange, green and yellow: the region's network of the first, second and third order
      ["*", "orange", 9, { road: "trunk" }],
      ["*", "green", 9, { road: "primary" }],
      ["*", "green", 11, { road: "secondary" }],
      ["*", "yellow", 13],
    ],
    hyphen: true,
    source: ["https://wiki.openstreetmap.org/wiki/ES:Normalización", wiki("Road_signs_in_Spain")],
  },
  fi: {
    rules: [
      ["", "red", 9, { digits: 1 }],
      // 1–39 are main roads of the first class, 40–99 of the second
      ["", "red", 9, { digits: 2, first: "123" }],
      ["", "yellow", 9, { digits: 2 }],
      ["", "outlined", 9, { digits: 3, road: "trunk primary" }],
      ["", "outlined", 11, { digits: 3 }],
      ["", "blue", 13],
    ],
    source: [AMERICANA, wiki("Road_signs_in_Finland")],
  },
  fo: { rules: [["", "outlined", 9]], source: [AMERICANA] },
  fr: FRANCE,
  gb: GREAT_BRITAIN,
  gg: GREAT_BRITAIN,
  gr: {
    // Greek letters, as on the signs, or Latin ones
    rules: [["Α A", "green-hex", 6], ["ΕΟ EO", "blue", 9], ...BY_CLASS],
    source: [AMERICANA],
    unsourced: "provincial roads",
  },
  hr: {
    rules: [
      ["A", "green-hex", 6],
      ["D", "blue", 9],
      ["", "yellow", 11, { digits: 4 }],
      ["L", "outlined", 13],
    ],
    source: [AMERICANA],
  },
  hu: {
    rules: [
      ["M", "blue", 6],
      ["", "green", 9, { digits: 3 }],
      ["", "white", 11, { road: "secondary" }],
    ],
    source: [wiki("Straßensystem_in_Ungarn", "de")],
    unsourced: "4 and more digits",
  },
  ie: {
    rules: [
      ["M", "blue", 6],
      ["N", "green-gold", 9],
      ["R", "outlined", 11],
      ["L", "outlined", 13],
    ],
    e: "none",
    source: [wiki("Road_signs_in_the_Republic_of_Ireland"), AMERICANA],
  },
  im: GREAT_BRITAIN,
  is: {
    rules: [
      ["", "outlined", 9, { digits: 2 }],
      ["", "outlined", 11],
    ],
    source: [AMERICANA],
  },
  it: ITALY,
  je: GREAT_BRITAIN,
  li: SWITZERLAND,
  lt: {
    rules: [
      ["A", "red", 6],
      ["", "yellow", 9, { digits: 3 }],
      ["", "blue", 11],
    ],
    source: [AMERICANA, wiki("Road_signs_in_Lithuania")],
  },
  lu: {
    rules: [
      ["A", "blue", 6],
      ["B", "blue", 9],
      ["N", "red", 9],
      ["CR", "yellow", 13],
    ],
    source: [AMERICANA, wiki("Roads_in_Luxembourg")],
  },
  lv: {
    rules: [
      ["A", "red", 6],
      ["P", "blue", 9],
      ["V", "white", 11, { road: "primary secondary" }],
    ],
    source: [AMERICANA],
    unsourced: "V",
  },
  mc: FRANCE,
  me: {
    rules: [["A", "green", 6], ["M", "blue", 9], ["R", "white", 11], ...BY_CLASS],
    hyphen: true,
    source: [AMERICANA, "https://commons.wikimedia.org/wiki/File:Wegschild_Montenegro_A-1.svg"],
    unsourced: "R",
  },
  mk: {
    // both scripts
    rules: [["A А", "green-hex", 6], ...BY_CLASS],
    source: [AMERICANA],
    unsourced: "R",
  },
  nl: {
    rules: [
      ["A", "red", 6],
      // N1–N99 are national roads
      ["N", "yellow", 9, { digits: 2 }],
      ["N", "yellow", 11],
      ["S", "outlined", 13],
    ],
    source: [AMERICANA],
  },
  no: {
    // signs 723.13 (riksveg) and 723.15 (fylkesveg)
    rules: [
      ["", "green", 9, { road: "motorway trunk" }],
      ["", "outlined", 9, { road: "primary" }],
      ["", "outlined", 13],
    ],
    source: ["https://lovdata.no/dokument/SF/forskrift/2005-10-07-1219"],
  },
  pl: {
    rules: [
      ["A S", "red", 6],
      ["", "red", 9, { digits: 2 }],
      ["", "yellow", 9, { digits: 3, road: "trunk primary" }],
      ["", "yellow", 11, { digits: 3 }],
    ],
    source: [AMERICANA, wiki("Straßensystem_in_Polen", "de")],
  },
  pt: {
    rules: [
      ["A", "blue", 6],
      ["IP", "green", 6],
      ["IC", "outlined", 9],
      ["EN ER N R", "outlined", 9, { road: "trunk primary" }],
      ["EN ER N R", "outlined", 11],
      ["*", "outlined", 13],
    ],
    source: [
      // Regulamento de Sinalização do Trânsito (Decreto Regulamentar 22-A/98)
      "https://www.madeira.gov.pt/Portals/27/Documentos/Legislacao/1998_10_01_DecReg_22A_98_AprovaoRegulamentodeSinalizacaodoTransito_RST.pdf",
    ],
  },
  ro: {
    rules: [
      ["A", "green", 6],
      ["DX DEx", "red", 6],
      ["DN", "red", 9],
      ["DJ", "blue", 11],
      ["DC", "yellow", 13],
    ],
    source: [AMERICANA, wiki("Straßensystem_in_Rumänien", "de")],
  },
  rs: {
    // both scripts
    rules: [["A А", "green-hex", 6], ...BY_CLASS],
    hyphen: true,
    source: [AMERICANA],
    unsourced: "all but A",
  },
  se: {
    rules: [
      ["", "blue", 9, { digits: 2 }],
      ["", "blue", 9, { digits: 3, road: "trunk primary" }],
      ["", "blue", 11, { digits: 3 }],
    ],
    source: [AMERICANA, wiki("Swedish_national_road")],
  },
  si: {
    // signs III-80, III-81 and III-82
    rules: [
      ["A", "green-hex", 6],
      ["H", "blue", 6],
      ["", "yellow", 9, { road: "motorway trunk primary" }],
      ["", "yellow", 11],
    ],
    source: [AMERICANA, wiki("Road_signs_in_Slovenia")],
  },
  sk: {
    rules: [
      ["D R", "red", 6],
      ["", "blue", 9, { digits: 2 }],
      ["", "blue", 11],
    ],
    source: [AMERICANA, wiki("Straßensystem_in_der_Slowakei", "de")],
  },
  sm: ITALY,
  tr: {
    rules: [
      ["O", "orange-hex", 6],
      ["D", "blue", 9],
      ["", "blue", 11],
    ],
    hyphen: true,
    source: [
      "https://www.kgm.gov.tr/SiteCollectionDocuments/KGMdocuments/Trafik/erismekontrollukarayollarindatrafikisaretlemestandartlari.pdf",
      AMERICANA,
    ],
  },
  ua: {
    // Cyrillic, as on the signs. Green where the road is a motorway.
    rules: [
      ["М M", "green", 6, { road: "motorway" }],
      ["М M", "blue", 6],
      ["Н H Р P", "white", 9],
      ["Т T", "white", 11],
    ],
    hyphen: true,
    source: [AMERICANA, wiki("Fernstraßen_in_der_Ukraine", "de")],
    unsourced: "Н, Р, Т",
  },
  va: ITALY,
  xk: {
    rules: [["R", "green-hex", 6, { road: "motorway trunk" }], ["N", "white", 9], ...BY_CLASS],
    hyphen: true,
    source: [AMERICANA],
    unsourced: "N, regional R",
  },
};

export const shieldRow = (country: string | undefined): ShieldRow =>
  (country && SHIELD_TABLE[country]) || NEUTRAL;
