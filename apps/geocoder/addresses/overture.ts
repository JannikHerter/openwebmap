/**
 * Overture Maps' `addresses` theme (docs/data-sources/addresses.md#overture): the official
 * registers of many countries in one format → our `Address`. The columns are the same
 * everywhere, what stands in them is not: "RULES" has a row per country.
 *
 * The rows come sorted by town and street (scripts/data/overture-addresses.sql), so a street is
 * looked at as a whole (`cleanStreet`) and only one street is in memory at a time. Pure
 * functions, no I/O (convert.ts reads and writes).
 */
import { type Address, expandStreet, type LocalNames, stripQualifier } from "./registers.ts";

/** One row of the theme, the columns as overture-addresses.sql writes them (tab separated). */
export interface OvertureRow {
  street: string;
  number: string;
  unit: string;
  postcode: string;
  postalCity: string;
  /** administrative levels, the largest first; empty where the country has fewer */
  levels: string[];
  lon: number;
  lat: number;
}

/**
 * The countries we take from Overture; each has its source note on the legal notice pages. Those
 * left out, and why: docs/data-sources/addresses.md#left-out.
 */
export const OVERTURE_COUNTRIES = [
  "de",
  "ee",
  "es",
  "fi",
  "fr",
  "hr",
  "is",
  "it",
  "lu", // only as a fallback for BD-Adresses
  "pl",
  "pt",
  "si",
  "sk",
] as const;
export type OvertureCountry = (typeof OVERTURE_COUNTRIES)[number];

/**
 * Countries we take only some states of (the first of `levels`). Germany: those whose registers
 * we don't read ourselves (registers.ts, `hkDeParser`); Bavaria publishes none.
 */
export const OVERTURE_STATES: Partial<Record<OvertureCountry, string[]>> = {
  de: ["BB", "HB", "HE", "HH", "MV", "NI", "SH", "SL", "ST", "TH"],
};

interface Place {
  city: string;
  /** village or district within it */
  loc?: string;
}

interface Rules {
  place(r: OvertureRow): Place;
  /** the street as people write it; undefined: no street to look for */
  street?(s: string, r: OvertureRow): LocalNames | undefined;
  /** `unit` holds a letter that belongs to the house number ("157" + "E"), not a flat. */
  unit?: "letter";
  /** The number's letter is written small ("14c"). */
  lowerCase?: boolean;
  /** A number that stands for "none yet" ("999"). */
  noNumber?: string;
  /** Higher ones are the register's own for buildings without a number ("9973"). */
  highestNumber?: number;
  /** Whether the row's postcode is part of the open data. */
  postcode?(r: OvertureRow): boolean;
  /**
   * Villages without street names number their houses per village: those addresses get the
   * village as their street, as OSM's addr:place. Without it they are left out.
   */
  villages?: boolean;
}

const last = (r: OvertureRow) => r.levels.at(-1) ?? "";
const level = (r: OvertureRow, i: number) => r.levels[i] ?? "";
const town = (city: string, loc?: string): Place =>
  loc && loc !== city ? { city, loc } : { city };

/** Small words within French, Spanish, Portuguese and Italian names, lower case there. */
const SMALL = new Set(
  (
    "a al alla alle allo ai agli da dal dalla de del dell della delle dello dels dei degli di do dos das " +
    "du des e ed el en et i in it la las le les lo los na nel nell nella no o os por sul " +
    "sulla sull um y"
  ).split(" "),
);

/**
 * "VIA DELL'ACQUA" → "Via dell'Acqua", "PRAÇA DE D. JOÃO II" → "Praça de D. João II". Only
 * for names written in capitals throughout; others stay as they are.
 */
export function nameCase(s: string): string {
  if (s !== s.toUpperCase()) return s;
  let first = true;
  return s.replace(/[\p{L}\p{M}]+/gu, (word, at: number) => {
    const lower = word.toLowerCase();
    const start = first;
    first = false;
    // (a numeral, not a word of the same letters: "XX SETTEMBRE", but "VI" only behind a name)
    if (/^(?:X{1,3}(?:IX|IV|V?I{0,3})|IX|IV|V?I{2,3}|VI)$/.test(word)) return word;
    // (the last word "I" is a numeral: "RUA D CARLOS I")
    const end = at + word.length;
    if (word === "I" && end === s.length) return word;
    if (!start && SMALL.has(lower) && s[end] !== ".") return lower;
    // the one letter before an apostrophe belongs to the next word ("Via d'Azeglio")
    if (!start && word.length <= 2 && /['’]/.test(s[end] ?? "")) return lower;
    return lower[0]?.toUpperCase() + lower.slice(1);
  });
}

const squeeze = (s: string) => s.replace(/\s+/g, " ").trim();

/** Italy's capitals write an accent as an apostrophe: "LOCALITA' CIPRESSINO" → "Località". */
function italianStreet(s: string): LocalNames {
  const accents: Record<string, string> = { A: "À", E: "È", I: "Ì", O: "Ò", U: "Ù" };
  return {
    default: nameCase(
      s.replace(/(\p{L}{3,})([AEIOU])['`’](?=\s|$)/gu, (_m, w: string, v: string) => {
        return w + (accents[v] ?? v);
      }),
    ),
  };
}

/**
 * Spain's cadastre names scattered houses by sector ("DISEMINADOS SECTOR NUM 1" 2146) or
 * plot ("POLIGONO 5 PARCELA 12"): nobody's address. A type may be one of two ("CALLEJA,
 * CALLEJON SAN ROQUE"): the first is taken. "CALLE PRADO DEL", "CALLE VIRGEN (DE LA)" and "CASERIO
 * SAHUCO, EL" have the article behind the name. The Balearic Islands' "PUERTO MAJOR" is Carrer
 * Major: the type stands there for every street and nowhere else.
 */
function spanishStreet(s: string): LocalNames | undefined {
  if (/^(DISEMINADOS?|EXTRARRADIO|TERRENOS|SOLAR)\b/iu.test(s) || /\bPARCELAS?\s+\d/iu.test(s))
    return undefined;
  return {
    default: nameCase(
      s
        .replace(/^PUERTO (?=\p{L})/u, "CARRER ")
        .replace(/^(\p{L}+), \p{L}{5,} (?=.)/u, "$1 ")
        .replace(/^(\p{L}+),/u, "$1")
        // (Galicia: "LUGAR OUTEIRO, O - PQ PIÑEIRO")
        .replace(/^(\p{L}+) ([^,]+), ?(D?[OA]S?)(?= - |$)/u, "$1 $3 $2")
        .replace(
          /^(\p{L}+) (.+?)(?: |, ?)\(?(DE LAS?|DE LOS|DE LES|DELS?|DE|LAS?|LOS|EL|ELS|LES)\)?$/u,
          "$1 $3 $2",
        )
        .replace(/,$/, ""),
    ),
  };
}

/** The postal service's abbreviations of Portugal's street types. */
const PORTUGUESE_TYPES: Record<string, string> = {
  AL: "ALAMEDA",
  ALDT: "ALDEAMENTO",
  AV: "AVENIDA",
  AZ: "AZINHAGA",
  BC: "BECO",
  BR: "BAIRRO",
  CAM: "CAMINHO",
  CAN: "CANADA",
  CC: "CALÇADA",
  CPO: "CAMPO",
  CSL: "CASAL",
  EN: "ESTRADA NACIONAL",
  EM: "ESTRADA MUNICIPAL",
  ER: "ESTRADA REGIONAL",
  ESC: "ESCADAS",
  ESCNH: "ESCADINHAS",
  ESTR: "ESTRADA",
  IMP: "IMPASSE",
  LAD: "LADEIRA",
  LG: "LARGO",
  LOTEAM: "LOTEAMENTO",
  MTE: "MONTE",
  PC: "PRAÇA",
  PCT: "PRACETA",
  QLHA: "QUELHA",
  QTA: "QUINTA",
  R: "RUA",
  RAMP: "RAMPA",
  SIT: "SÍTIO",
  TV: "TRAVESSA",
  URB: "URBANIZAÇÃO",
  VLA: "VIELA",
  VR: "VEREDA",
};

/**
 * "SERZEDELO GMR" (Guimarães), "VEIROS ETZ" (Estremoz): the post adds the municipality's three
 * letters to a name there is twice. Not "PONTE DE SOR", "FONTE BOA", "RIO MAU".
 */
const PORTUGUESE_CODE =
  /(?<! D[AEO]S?) (?!(?:BOA|BOM|FOZ|LUZ|MAR|MAU|MOU|PAU|REI|RIO|SAL|SOL|SUL|VIA)$)[A-Z]{3}$/;

/**
 * Istria's streets have a Croatian and an Italian name ("Ulica Kašćuni - Via Castion"): OSM may
 * have either or both. "Nema naziva - Luke" is a hamlet without street names ("no name").
 */
function croatianStreet(s: string): LocalNames {
  const name = s.replace(/^Nema naziva - /, "").replace(/^Ul\. /, "Ulica ");
  const [hr = "", it, more] = name.split(" - ");
  return it && more === undefined ? { default: name, hr, it } : { default: name };
}

/**
 * Germany's states tell streets of one name apart by the village in brackets or behind a comma:
 * "Hauptstraße (Hohlstedt)", "An den Teichen, Carum", but "Gagern, Zum Anger" in Gagern and
 * "Hinnenkamp, Burgstraße". What the brackets hold can also be a code ("(NB)") or the numbers
 * "(34-56)", and stands without brackets too: "Leerer Landstraße -Po-", "Rathausstraße 1-33",
 * "Siedenlangenbeck Nr.". Lübeck's "Große Kiesau 5/" are the houses in the courtyard of number 5,
 * North Rhine-Westphalia's "Pseudostraße" stands for no street.
 */
function germanStreet(s: string, town: string): { street: string; village?: string } | undefined {
  if (/\d\s*\/$/.test(s) || /^(Pseudostraße|unbekannt)$/i.test(s)) return undefined;
  const name = expandStreet(s.replace(/\.\(/, ". (")).replace(
    /(?: (?:Nr\.|-[\p{L}\d]+-|\d+[a-z]?(?: ?[-,] ?\d+[a-z]?)+(?: (?:ung|(?:un)?ger)\.)?)|(?<=\p{Ll})-\p{Lu}\p{Ll}-)$/u,
    "",
  );
  const inBrackets = /\(([^()]*)\)$/.exec(name)?.[1] ?? "";
  const street = stripQualifier(name);
  const [, a = "", b = ""] = /^([^,\d]+), ?([^,\d]+)$/.exec(street) ?? [];
  const isStreet = (n: string) =>
    /(straße|weg|platz|allee|ring|gasse|damm|ufer)$/i.test(n) ||
    /^(Am|An|Auf|Im|In|Zu[mr]) /.test(n);
  if (a && b) {
    return a === town || (isStreet(b) && !isStreet(a))
      ? { street: b, village: a }
      : { street: a, village: b };
  }
  return /^\p{Lu}\p{Ll}{2}[^,\d]*$/u.test(inBrackets) && !/^Block /.test(inBrackets)
    ? { street, village: inBrackets }
    : { street };
}

/** "Buxtehude, Hansestadt", "Norden,St.", "Stadtgemeinde Bremen" → the town's name. */
const germanTown = (s: string) => s.replace(/,.*$/, "").replace(/^Stadtgemeinde /, "");

/** Estonian place names, without the kind of place behind them. */
const stripKind = (s: string) =>
  s.replace(/\s+(küla|linn|linnaosa|alevik|alev|vald|väikekoht|aiandusühistu|suvilaühistu)$/u, "");

const RULES: Record<OvertureCountry, Rules> = {
  de: {
    place: (r) => {
      const city = germanTown(last(r));
      return town(city, germanStreet(squeeze(r.street), city)?.village);
    },
    street: (s, r) => {
      const name = germanStreet(s, germanTown(last(r)))?.street;
      return name ? { default: name } : undefined;
    },
    // (some states' are capitals, "14" + "C", "14C": on the sign and in OSM "14c")
    unit: "letter",
    lowerCase: true,
    noNumber: "999",
    // (the highest real one is about 1500, in Cologne)
    highestNumber: 1999,
    // (Bremen's open data are "Hauskoordinaten ohne Postleitzahlen")
    postcode: (r) => level(r, 0) !== "HB",
  },
  // without a street there is a farm's name in `number`
  // ("Dirhami küla / Derhamn", "Pürksi küla / Birkas,Pürksi keskus": with its Swedish name)
  ee: { place: (r) => town(stripKind(last(r).replace(/\s*[/,].*$/, ""))) },
  es: { place: (r) => town(last(r)), street: spanishStreet, unit: "letter" },
  // "AURA KK": the post office of Aura's church village
  fi: { place: (r) => town(nameCase(last(r).replace(/ (KK|AS|TL)$/, ""))) },
  fr: { place: (r) => town(last(r)) },
  hr: {
    // "14/1 Vela Luka": the hamlets around the town
    place: (r) => town(last(r).replace(/^\d+(\/\d+)? /, "")),
    street: croatianStreet,
  },
  // "Selfoss, dreifbýli" (the countryside around it)
  is: { place: (r) => town(last(r).replace(/,.*$/, "")), unit: "letter" },
  it: { place: (r) => town(last(r)), street: italianStreet, unit: "letter" },
  lu: { place: (r) => town(last(r)) }, // localité (the separate commune is absent)
  // (the municipality, `levels[1]`, is another place than the village the number belongs to)
  pl: {
    place: (r) => town(level(r, 2)),
    street: (s) => ({ default: s.replace(/^ul\. ?/, "") }),
    villages: true,
  },
  pt: {
    place: (r) => town(nameCase(last(r).replace(PORTUGUESE_CODE, ""))),
    street: (s) => {
      if (/^SEM DESIGNA[CÇ][AÃ]O$/.test(s)) return undefined; // "without a name"
      const [type = "", ...rest] = s.split(" ");
      return { default: nameCase([PORTUGUESE_TYPES[type] ?? type, ...rest].join(" ")) };
    },
  },
  // "Setnica - del": the part of a village in this municipality
  si: {
    place: (r) => town(r.postalCity || level(r, 1), level(r, 2).replace(/ - del$/, "")),
    street: (s) => ({ default: s.replace(/ - del$/, "") }),
  },
  sk: { place: (r) => town(level(r, 1), level(r, 2)), villages: true },
};

/**
 * A house number people can look for: digits, a letter or two ("12a", "12 bis"), a second
 * number ("14/2", "20-22"). Not "S-N" (sin número), "CASA 4 28", "Sillaotsa", "0".
 */
const NUMBER =
  /^\d{1,5}(?: ?\p{L}{1,2}| ?(?:bis|ter|quater|quinquies))?(?:[/-]\d{1,5}(?: ?\p{L}{1,2})?|\/\p{L})?$/iu;

/** The number as OSM writes it, or undefined when it is none. */
export function overtureNumber(r: OvertureRow, rules: Rules): string | undefined {
  // (a typist's letter O among digits: Portugal's "1OA")
  let n = squeeze(r.number)
    .replace(/^0+(?=\d)/, "")
    .replace(/(?<=\d)O(?=[\dA-Z])/g, "0");
  if (!/^[1-9]/.test(n) || !NUMBER.test(n) || n === rules.noNumber) return undefined;
  if (rules.highestNumber && Number.parseInt(n, 10) > rules.highestNumber) return undefined;
  // (a capital letter stays: Italy's "157/E" and Spain's "249A" are signs on the wall; the
  // search compares without case)
  n = n.replace(/(\d) (\p{L}{1,2})$/u, "$1$2");
  if (rules.lowerCase) n = n.toLowerCase();
  const unit = squeeze(r.unit);
  if (rules.unit === "letter" && /^\d+$/.test(n)) {
    if (/^\p{L}$/u.test(unit)) return `${n}${rules.lowerCase ? unit.toLowerCase() : unit}`;
    if (/^(bis|ter|quater)$/i.test(unit)) return `${n} ${unit.toLowerCase()}`;
  }
  return n;
}

/** What the converter left out, and why (printed per country). */
export interface OvertureStats {
  rows: number;
  /** no number, or one nobody can look for */
  number: number;
  /** no street, and the country doesn't number its villages (or no town) */
  street: number;
  /** the same address again (a flat, a second entrance) */
  repeated: number;
  /** on a point that several numbers of the street share: a guess, not the house */
  guessed: number;
  written: number;
}

export const emptyStats = (): OvertureStats => ({
  rows: 0,
  number: 0,
  street: 0,
  repeated: 0,
  guessed: 0,
  written: 0,
});

/** From how many different numbers on one point the point is the street's, not a house's. */
const GUESS_NUMBERS = 4;
/** Two entries of one number closer than this are the same house. */
const SAME_HOUSE_M = 150;

function metres(a: { lon: number; lat: number }, b: { lon: number; lat: number }): number {
  const dx = (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, a.lat - b.lat) * 111_320;
}

/** The addresses of one street (rows of the same town, street and postcode). */
export function cleanStreet(
  rows: OvertureRow[],
  country: OvertureCountry,
  stats: OvertureStats,
): Address[] {
  const rules = RULES[country];
  stats.rows += rows.length;
  const first = rows[0];
  if (!first) return [];
  const place = rules.place(first);
  const raw = squeeze(first.street);
  const village = place.loc ?? place.city;
  const names = raw
    ? (rules.street ?? ((s: string) => ({ default: s })))(raw, first)
    : rules.villages && village
      ? { default: village }
      : undefined;
  if (!names?.default || !place.city) {
    stats.street += rows.length;
    return [];
  }
  const pc = rules.postcode?.(first) === false ? undefined : postcode(country, first.postcode);

  const byNumber = new Map<string, Address[]>();
  const numbersAt = new Map<string, Set<string>>();
  const spot = (p: { lon: number; lat: number }) => `${p.lon} ${p.lat}`;
  for (const r of rows) {
    const n = overtureNumber(r, rules);
    if (!n || !Number.isFinite(r.lon) || !Number.isFinite(r.lat)) {
      stats.number++;
      continue;
    }
    const a: Address = {
      c: country,
      s: names,
      n,
      city: { default: place.city },
      lon: round6(r.lon),
      lat: round6(r.lat),
      src: `ov-${country}`,
    };
    if (pc) a.pc = pc;
    if (place.loc && place.loc !== names.default) a.loc = place.loc;
    // the flats and entrances of a house count as one number at its point
    const at = numbersAt.get(spot(a)) ?? new Set();
    numbersAt.set(spot(a), at.add(/^\d+/.exec(n)?.[0] ?? n));
    const key = n.toLowerCase().replace(/\s+/g, "");
    const same = byNumber.get(key);
    if (!same) byNumber.set(key, [a]);
    else if (same.some((b) => metres(a, b) < SAME_HOUSE_M)) stats.repeated++;
    else same.push(a);
  }
  const out: Address[] = [];
  for (const list of byNumber.values()) {
    for (const a of list) {
      if ((numbersAt.get(spot(a))?.size ?? 0) >= GUESS_NUMBERS) stats.guessed++;
      else out.push(a);
    }
  }
  stats.written += out.length;
  return out;
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** Postcodes as people write them; what isn't one is left out. */
function postcode(country: OvertureCountry, raw: string): string | undefined {
  const pc = raw.trim();
  if (!/^\d[\d-]{2,7}$/.test(pc)) return undefined;
  // "110 00", as OSM and the post write it
  if (country === "sk") return pc.replace(/^(\d{3})(\d{2})$/, "$1 $2");
  return pc;
}

/** One line of overture-addresses.sql: tab separated, the levels last. */
export function parseRow(line: string): OvertureRow {
  const f = line.split("\t");
  return {
    lon: Number(f[0]),
    lat: Number(f[1]),
    street: f[2] ?? "",
    number: f[3] ?? "",
    unit: f[4] ?? "",
    postcode: f[5] ?? "",
    postalCity: f[6] ?? "",
    levels: f.slice(7).filter(Boolean),
  };
}

/** Whether two rows belong to one street of one town (the rows are sorted by these). */
export function sameStreet(a: OvertureRow, b: OvertureRow): boolean {
  return (
    a.street === b.street &&
    a.postcode === b.postcode &&
    a.postalCity === b.postalCity &&
    a.levels.length === b.levels.length &&
    a.levels.every((l, i) => l === b.levels[i])
  );
}
