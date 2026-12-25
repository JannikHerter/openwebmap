import type { PlaceFact } from "@openwebmap/shared";

/**
 * Up to four facts about a sight or a town from its Wikidata item (CC0): how high, how old, by
 * whom, how many people. Which ones, goes by the kind of place. What Wikidata isn't sure about
 * is left out: a wrong number is worse than none (docs/data-sources/places.md#facts).
 */

export const MAX_FACTS = 4;

type Id = PlaceFact["id"];

/** A building or another thing somebody made. */
const BUILT: Id[] = ["height", "began", "opened", "architect", "style"];
const ART: Id[] = ["creator", "architect", "began", "height"];

/** `osm_key=osm_value` → the facts worth a line, best first. The first match counts. */
const KINDS: Array<[name: string, kinds: RegExp, wanted: Id[]]> = [
  [
    "town",
    /^place=(city|town|village|hamlet|municipality|borough|suburb|quarter|neighbourhood|isolated_dwelling)$/,
    ["population", "area", "elevation"],
  ],
  ["border", /^boundary=administrative$/, ["population", "area", "elevation"]],
  ["area", /^place=(country|state|region|province|county|district)$/, ["population", "area"]],
  ["island", /^place=(island|islet|archipelago)$/, ["population", "area", "length"]],
  ["peak", /^natural=(peak|volcano)$/, ["elevation", "prominence"]],
  ["pass", /^(mountain_pass=.*|natural=saddle|tourism=viewpoint)$/, ["elevation"]],
  ["hut", /^tourism=(alpine_hut|wilderness_hut)$/, ["elevation", "began", "opened", "capacity"]],
  ["lake", /^(natural=water|water=.*)$/, ["area", "depth", "elevation", "length"]],
  ["river", /^waterway=(river|stream|canal)$/, ["length"]],
  ["waterfall", /^waterway=waterfall$/, ["height"]],
  ["dam", /^waterway=dam$/, ["height", "length", "began", "opened"]],
  ["cave", /^natural=cave_entrance$/, ["length", "depth"]],
  [
    "park",
    /^(leisure=(park|garden|nature_reserve)|landuse=cemetery|boundary=(national_park|protected_area))$/,
    ["area", "founded", "opened"],
  ],
  [
    "zoo",
    /^tourism=(zoo|aquarium|theme_park)$/,
    ["founded", "opened", "area", "visitors", "architect"],
  ],
  ["stadium", /^leisure=stadium$/, ["capacity", "opened", "architect"]],
  [
    "stage",
    /^amenity=(theatre|cinema|arts_centre|concert_hall|music_venue)$/,
    ["capacity", "founded", "opened", "architect"],
  ],
  [
    "museum",
    /^(tourism=(museum|gallery)|amenity=library)$/,
    ["founded", "opened", "visitors", "architect", "style"],
  ],
  ["university", /^amenity=(university|college)$/, ["founded", "students"]],
  ["bridge", /^(man_made=bridge|building=bridge|bridge=yes)$/, ["length", ...BUILT]],
  ["art", /^(tourism=artwork|historic=(memorial|monument)|amenity=fountain)$/, ART],
  [
    "building",
    /^(building=.*|amenity=(place_of_worship|townhall|monastery|courthouse|clock)|historic=(castle|building|ruins|fort|fortress|manor|palace|church|monastery|city_gate|tower|citywalls|aqueduct|archaeological_site)|man_made=(tower|lighthouse|water_tower|communications_tower|windmill|watermill|observatory|chimney|obelisk|pier)|railway=(station|halt)|tourism=(attraction|hotel))$/,
    BUILT,
  ],
];

/** Which row of the table a place's category belongs to; undefined for one without facts. */
export function factKind(category: string | undefined): string | undefined {
  return category ? KINDS.find(([, kinds]) => kinds.test(category))?.[0] : undefined;
}

/** What nature or a border makes: its coordinates may be far from ours (a river's mouth). */
const ANYWHERE = new Set(["border", "area", "island", "peak", "pass", "lake", "river", "park"]);

/**
 * Whether the item counts only near the place: else it is a brand's, or the town's that a hamlet
 * 12 km away is tagged with.
 */
export function needsNearItem(kind: string): boolean {
  return !ANYWHERE.has(kind);
}

interface Snak {
  datavalue?: { value?: unknown };
}
interface Claim {
  rank?: string;
  mainsnak?: Snak;
  qualifiers?: Record<string, Snak[]>;
}
export type FactsItem = {
  entities?: Record<string, { claims?: Record<string, unknown> }>;
};

const PROPERTY = {
  population: "P1082",
  visitors: "P1174",
  students: "P2196",
  capacity: "P1083",
  elevation: "P2044",
  height: "P2048",
  length: "P2043",
  area: "P2046",
  depth: "P4511",
  prominence: "P2660",
  opened: "P1619",
  began: "P571",
  founded: "P571",
  architect: "P84",
  creator: "P170",
  style: "P149",
} satisfies Record<Id, string>;

/** Counts that change: only with the year they are from, and none that is older than this. */
const COUNTED = new Set<Id>(["population", "visitors", "students"]);
const MAX_AGE_YEARS = 20;

const METRES: Record<string, number> = {
  Q11573: 1,
  Q828224: 1000,
  Q174728: 0.01,
  Q174789: 0.001,
  Q3710: 0.3048,
  Q253276: 1609.344,
};
const SQUARE_METRES: Record<string, number> = {
  Q25343: 1,
  Q35852: 1e4,
  Q712226: 1e6,
  Q81292: 4046.856,
  Q232291: 2589988.11,
};

/** What a value can be at all: a slip of the unit is more likely than a tower of 3 km. */
const LIMITS: Partial<Record<Id, [min: number, max: number]>> = {
  elevation: [-500, 9000],
  height: [0.2, 1000],
  depth: [0.2, 12_000],
  prominence: [1, 9000],
};

/** A date of birth: a memorial tagged with the item of the person it is for. */
const PERSON = "P569";
/** Residents, headquarters, industry, legal form, employees: the building's owner or tenant. */
const NOT_A_BUILDING = ["P1082", "P159", "P452", "P1454", "P1128"];

/** Institutions: one that ended (P576) isn't what stands there today. */
const INSTITUTIONS = new Set(["museum", "stage", "stadium", "zoo", "university", "park"]);

/**
 * Kinds of item (P31) whose dates and numbers never belong on a card: the memorial at a
 * concentration camp is often tagged with the camp's item, and "Opened 1943" would be its first
 * line. Wikidata's subclasses of concentration camp (Q152081) that were in Europe.
 */
const CAMPS = new Set([
  ...["Q152081", "Q328468", "Q153813", "Q1719244", "Q461741", "Q678820", "Q15644358"],
  ...["Q15806875", "Q111945281", "Q1068729", "Q6983402", "Q55118208"],
]);

const value = (snak: Snak | undefined) => snak?.datavalue?.value as Record<string, unknown>;
const idOf = (snak: Snak | undefined) => {
  const id = value(snak)?.id;
  return typeof id === "string" && /^Q\d+$/.test(id) ? id : undefined;
};

/** "+2017-12-31T00:00:00Z" → 2017; undefined before the common era. */
function yearOf(time: unknown): number | undefined {
  const m = /^\+(\d{4,})-/.exec(typeof time === "string" ? time : "");
  return m && Number(m[1]) > 0 ? Number(m[1]) : undefined;
}

/**
 * A property's statements that hold today, for the whole place: of its preferred ones, if there are
 * any. (A doubtful preferred one doesn't make a lower one right.)
 */
function statements(claims: Record<string, unknown>, id: Id): Claim[] {
  const all = claims[PROPERTY[id]];
  const usable = ((Array.isArray(all) ? all : []) as Claim[]).filter(
    (c) => c.rank !== "deprecated",
  );
  const preferred = usable.filter((c) => c.rank === "preferred");
  const has = (c: Claim, qualifier: string) => !!c.qualifiers?.[qualifier]?.length;
  return (preferred.length ? preferred : usable).filter(
    (c) =>
      value(c.mainsnak) &&
      // over (P582), or "about" and "presumably" (P1480)
      !has(c, "P582") &&
      !has(c, "P1480") &&
      // of a part (P518): the year its nave was begun. A height is always one of a part
      // ("to the tip", "of the towers"): `measured` takes the highest
      (id === "height" || !has(c, "P518")) &&
      // a lake's mean depth (P1013: by which criterion)
      !(id === "depth" && idOf(c.qualifiers?.P1013?.[0]) === "Q202785"),
  );
}

/** A number in metres, m² or as counted; undefined with a unit we don't know. */
function amountOf(claim: Claim, id: Id): number | undefined {
  const { amount, unit } = value(claim.mainsnak);
  const n = Number(amount);
  if (typeof amount !== "string" || typeof unit !== "string" || !Number.isFinite(n)) return;
  const q = unit.split("/").at(-1) ?? "";
  if (COUNTED.has(id) || id === "capacity")
    return unit === "1" && n > 0 && Number.isInteger(n) ? n : undefined;
  const size = n * ((id === "area" ? SQUARE_METRES : METRES)[q] ?? Number.NaN);
  const [min, max] = LIMITS[id] ?? [Number.MIN_VALUE, Number.POSITIVE_INFINITY];
  return size >= min && size <= max ? size : undefined;
}

/** The one number the statements agree on (3 % apart at most), with the year it is from. */
function measured(claims: Record<string, unknown>, id: Id, thisYear: number) {
  let found = statements(claims, id).flatMap((c) => {
    const amount = amountOf(c, id);
    const year = yearOf(value(c.qualifiers?.P585?.[0])?.time);
    const part = !!c.qualifiers?.P518?.length;
    return amount === undefined ? [] : [{ amount, part, ...(year ? { year } : {}) }];
  });
  if (COUNTED.has(id))
    found = found.filter((f) => f.year && f.year <= thisYear && f.year > thisYear - MAX_AGE_YEARS);
  // the newest one, where they say of when they are
  if (found.every((f) => f.year)) {
    const newest = Math.max(...found.map((f) => f.year ?? 0));
    found = found.filter((f) => f.year === newest);
  }
  found.sort((a, b) => b.amount - a.amount);
  const [first] = found;
  const last = found.at(-1);
  if (!first || !last) return;
  // (the parts of a height differ, and the highest is the height)
  const agree = first.amount - last.amount <= Math.abs(first.amount) * 0.03;
  if (!agree && !found.every((f) => f.part)) return;
  return { value: first.amount, ...(COUNTED.has(id) && first.year ? { year: first.year } : {}) };
}

/** The year, decade or century the statements agree on. */
function dated(claims: Record<string, unknown>, id: Id, thisYear: number) {
  const found = statements(claims, id).map((c) => {
    const { time, precision } = value(c.mainsnak);
    const year = yearOf(time);
    const sure = year && year <= thisYear && typeof precision === "number" ? precision : 0;
    if (!year || sure < 7) return undefined;
    if (sure === 7) return { value: Math.ceil(year / 100), precision: "century" as const };
    if (sure === 8) return { value: year - (year % 10), precision: "decade" as const };
    return { value: year };
  });
  const [first] = found;
  return found.every((f) => f?.value === first?.value && f?.precision === first?.precision)
    ? first
    : undefined;
}

/** A fact whose text is the name of other items (an architect): `named` fills it in. */
export type RawFact = PlaceFact & { items?: string[] };

/** More architects than this: a cathedral's list, not an answer to "by whom". */
const MAX_PEOPLE = 3;
/** A building opened this soon after it was begun: one date is enough. */
const SAME_TIME_YEARS = 10;

/** The facts of an item for a kind of place, best first; at most `MAX_FACTS` once named. */
export function parseFacts(
  json: FactsItem,
  kind: string,
  thisYear = new Date().getFullYear(),
): RawFact[] {
  const claims = Object.values(json.entities ?? {})[0]?.claims;
  const wanted = KINDS.find(([name]) => name === kind)?.[2];
  if (!claims || !wanted || claims[PERSON]) return [];
  const types = Array.isArray(claims.P31) ? (claims.P31 as Claim[]) : [];
  if (types.some((c) => CAMPS.has(idOf(c.mainsnak) ?? ""))) return [];
  if (INSTITUTIONS.has(kind) && claims.P576) return [];
  // a town hall tagged with its municipality's item, an office with its company's
  if ((kind === "building" || kind === "art") && NOT_A_BUILDING.some((p) => claims[p])) return [];
  const facts: RawFact[] = [];
  for (const id of wanted) {
    if (id === "architect" || id === "creator" || id === "style") {
      const items = statements(claims, id).flatMap((c) => idOf(c.mainsnak) ?? []);
      if (id === "architect" && facts.some((f) => f.id === "creator")) continue;
      const people = [...new Set(items)];
      if (people.length && people.length <= MAX_PEOPLE) facts.push({ id, items: people });
      continue;
    }
    const time = id === "opened" || id === "began" || id === "founded";
    const found = time ? dated(claims, id, thisYear) : measured(claims, id, thisYear);
    if (found) facts.push({ id, ...found });
  }
  const start = facts.find((f) => f.id === "began" || f.id === "founded");
  const opened = facts.find((f) => f.id === "opened");
  const years = (f: RawFact) => (f.precision === "century" ? 100 : 1) * (f.value ?? 0);
  const once = start && opened && Math.abs(years(opened) - years(start)) < SAME_TIME_YEARS;
  // a state's or a very large municipality's elevation says nothing (a lake's does)
  const large = kind !== "lake" && facts.some((f) => f.id === "area" && (f.value ?? 0) > 5e9);
  return facts.filter((f) => !(once && f === start) && !(large && f.id === "elevation"));
}

/** The items whose names `named` needs. */
export function itemsToName(facts: RawFact[]): string[] {
  return [...new Set(facts.flatMap((f) => f.items ?? []))];
}

export interface Labels {
  entities?: Record<string, { labels?: Record<string, { value?: string } | undefined> }>;
}

/**
 * The facts with the names filled in. A person's name may come in English or the same in every
 * language ("mul"); a style ("Gothic architecture") only in the user's. Without all its names a
 * fact is left out.
 */
export function named(facts: RawFact[], labels: Labels | undefined, lang: string): PlaceFact[] {
  const out: PlaceFact[] = [];
  for (const { items, ...fact } of facts) {
    if (!items) {
      out.push(fact);
      continue;
    }
    const names = items.map((id) => {
      const texts = labels?.entities?.[id]?.labels;
      const own = texts?.[lang]?.value;
      return own || fact.id === "style" ? own : (texts?.mul?.value ?? texts?.en?.value);
    });
    if (names.every((n) => typeof n === "string" && n.trim()))
      out.push({ ...fact, text: names.join(", ").slice(0, 160) });
  }
  return out.slice(0, MAX_FACTS);
}
