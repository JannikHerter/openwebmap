import type { TraitId } from "@openwebmap/shared/ask";

/**
 * What a place's OSM tags say about a trait. `tag` is the proof, as a mapper wrote it. Only
 * what the tag means by OSM's documentation: a missing tag is never a no. Pure.
 */
export interface TagFact {
  /** undefined: the tag speaks of it but is neither ("limited"). */
  value: boolean | undefined;
  tag: string;
  /** Usually so for this kind of place, but nobody wrote it down. */
  usually?: true;
}

type Tags = Record<string, string>;
type Reader = (t: Tags) => TagFact | undefined;

const YES = /^(yes|only|designated|public|permissive|customers|free|\d+)$/;
const NO = /^(no|none|private)$/;

/** The first of these keys that is a yes, else one that is a no, else one that is neither. */
const keys =
  (...names: string[]): Reader =>
  (t) => {
    let rest: TagFact | undefined;
    for (const key of names) {
      const v = t[key];
      if (v === undefined) continue;
      if (YES.test(v)) return { value: true, tag: `${key}=${v}` };
      const value = NO.test(v) ? false : undefined;
      if (!rest || (rest.value === undefined && value === false))
        rest = { value, tag: `${key}=${v}` };
    }
    return rest;
  };
/** A yes for one of the values, whatever else the key can be. */
const is =
  (key: string, re: RegExp): Reader =>
  (t) =>
    (t[key] ?? "").split(";").some((v) => re.test(v.trim()))
      ? { value: true, tag: `${key}=${t[key]}` }
      : undefined;
const first =
  (...readers: Reader[]): Reader =>
  (t) => {
    let no: TagFact | undefined;
    for (const r of readers) {
      const f = r(t);
      if (f?.value) return f;
      no ??= f;
    }
    return no;
  };

const CARDS = [
  "payment:cards",
  "payment:credit_cards",
  "payment:debit_cards",
  "payment:visa",
  "payment:mastercard",
  "payment:girocard",
  "payment:maestro",
  "payment:contactless",
  "payment:electronic_cash",
];
/** What usually costs nothing. (Up a church tower it does.) */
const FREE_KIND: Reader = (t) => (t.man_made === "tower" ? undefined : FREE(t));
const FREE = first(
  is(
    "leisure",
    /^(playground|park|picnic_table|nature_reserve|dog_park|fitness_station|bird_hide)$/,
  ),
  is("tourism", /^(viewpoint|artwork|picnic_site)$/),
  is("historic", /^(memorial|monument|city_gate|citywalls|wayside_cross|wayside_shrine)$/),
  is("natural", /^(beach|spring|peak)$/),
  is("amenity", /^(bench|shelter|fountain|drinking_water|library)$/),
);

const INDOOR_KIND = first(
  is(
    "leisure",
    /^(indoor_play|sports_hall|bowling_alley|escape_game|ice_rink|trampoline_park|fitness_centre|sauna|amusement_arcade)$/,
  ),
  is("tourism", /^(museum|gallery|aquarium)$/),
  is("amenity", /^(cinema|theatre|library|planetarium)$/),
  is("shop", /./),
);
const OUTDOOR_KIND = is(
  "leisure",
  /^(playground|park|garden|pitch|nature_reserve|picnic_table|fitness_station|dog_park|track)$/,
);
/** A museum village, an outdoor pool: not what their kind usually is. */
const OUTSIDE = first(
  is("theatre:type", /^(open_air|amphi)$/),
  is("museum", /^(open_air|open-air|outdoor)$/),
  is("water_park", /^outdoor$/),
  is("location", /^outdoor$/),
  is("name", /freilicht|freiluft|open[- ]?air|openlucht|plein[- ]air|skanzen|freibad|naturbad/i),
);
const POOL_KIND = is("leisure", /^(swimming_pool|water_park|swimming_area|bathing_place)$/);
const INDOOR_NAME = /hallen|indoor|therm|binnen|couvert/i;
/** "Hallenbad Westbad" says it in its name. */
const INDOOR_POOL = (t: Tags) =>
  POOL_KIND(t) || t.sport === "swimming" ? is("name", INDOOR_NAME)(t) : undefined;
/** Has its water under the open sky: closed when it is cold. */
export const isOutdoorPool = (t: Tags) =>
  /^(swimming_pool|water_park|swimming_area|bathing_place)$/.test(t.leisure ?? "") &&
  t.indoor !== "yes" &&
  !INDOOR_NAME.test(t.name ?? "") &&
  !!OUTSIDE(t);

const READERS: Record<TraitId, Reader> = {
  // OSM has no tag for these: only the place's own words
  quiet: () => undefined,
  cozy: () => undefined,
  lively: () => undefined,
  groups: () => undefined,
  laptop: () => undefined,
  vegan: first(keys("diet:vegan"), is("cuisine", /^vegan$/)),
  vegetarian: first(
    keys("diet:vegetarian"),
    // (what is vegan is vegetarian; a place without vegan food may still have vegetarian)
    (t) => {
      const f = keys("diet:vegan")(t);
      return f?.value ? f : undefined;
    },
    is("cuisine", /^(vegetarian|vegan)$/),
  ),
  glutenFree: keys("diet:gluten_free"),
  halal: keys("diet:halal"),
  organic: keys("organic"),
  regional: is("cuisine", /^(regional|swabian|bavarian|local)$/),
  breakfast: first(keys("breakfast"), is("cuisine", /^breakfast$/)),
  brunch: first(keys("brunch"), is("cuisine", /^brunch$/)),
  lunchMenu: keys("lunch:specials", "lunch:menu"),
  cake: first(is("cuisine", /^(cake|pastry)$/), is("shop", /^(pastry|confectionery)$/)),
  outdoorSeating: (t) => {
    const v = t.outdoor_seating;
    if (v) return { value: v !== "no", tag: `outdoor_seating=${v}` };
    return first(is("amenity", /^biergarten$/), keys("biergarten"))(t);
  },
  beerGarden: first(
    is("amenity", /^biergarten$/),
    keys("biergarten"),
    is("outdoor_seating", /^(beer_garden|biergarten)$/),
  ),
  playArea: first(keys("kids_area", "indoor_play"), is("leisure", /^(playground|indoor_play)$/)),
  kidsMenu: keys("kids_menu", "kids_meals"),
  highchair: keys("highchair"),
  changingTable: first(keys("changing_table"), keys("diaper")),
  wheelchair: keys("wheelchair"),
  wheelchairToilet: keys("toilets:wheelchair"),
  toilets: first(is("amenity", /^toilets$/), keys("toilets")),
  dogs: first(
    is("dog", /^(yes|leashed|outside)$/),
    keys("dog", "dogs"),
    is("leisure", /^dog_park$/),
  ),
  wifi: (t) => {
    const v = t.internet_access;
    return v
      ? {
          value: /^(wlan|wifi|yes)$/.test(v) ? true : v === "no" ? false : undefined,
          tag: `internet_access=${v}`,
        }
      : undefined;
  },
  cards: (t) => {
    const f = keys(...CARDS)(t);
    // one card that isn't taken doesn't mean that none is
    if (f?.value === false && f.tag !== "payment:cards=no" && t["payment:cash"] !== "only")
      return { ...f, value: undefined };
    return f;
  },
  cashOnly: (t) =>
    t["payment:cash"] === "only"
      ? { value: true, tag: "payment:cash=only" }
      : t["payment:cards"] === "no"
        ? { value: true, tag: "payment:cards=no" }
        : keys(...CARDS)(t)?.value
          ? { value: false, tag: keys(...CARDS)(t)?.tag ?? "" }
          : undefined,
  reservation: (t) => {
    const v = t.reservation;
    return v ? { value: v !== "no", tag: `reservation=${v}` } : undefined;
  },
  takeaway: keys("takeaway"),
  delivery: keys("delivery"),
  liveMusic: keys("live_music"),
  sportsTv: keys("sport_tv", "live_sports"),
  view: is("tourism", /^viewpoint$/),
  parking: is("amenity", /^parking$/),
  free: (t) => {
    // (free for the first hours, or only in winter: for this visit nobody knows)
    if (t["fee:conditional"])
      return { value: undefined, tag: `fee:conditional=${t["fee:conditional"]}` };
    if (t.fee)
      return {
        value: t.fee === "no" ? true : t.fee === "yes" ? false : undefined,
        tag: `fee=${t.fee}`,
      };
    if (t.charge) return { value: false, tag: `charge=${t.charge}` };
    const kind = FREE_KIND(t);
    return kind && { ...kind, usually: true };
  },
  indoor: (t) => {
    const said = keys("indoor")(t);
    if (said) return said;
    const [outside, pool] = [OUTSIDE(t), INDOOR_POOL(t)];
    // ("Hallen- und Freibad" is both)
    if (pool) return pool;
    return outside ? { ...outside, value: false } : INDOOR_KIND(t);
  },
  outdoor: (t) => {
    const inside = keys("indoor")(t);
    if (inside?.value) return { ...inside, value: false };
    const [outside, pool] = [first(OUTSIDE, OUTDOOR_KIND)(t), INDOOR_POOL(t)];
    return outside ?? (pool && { ...pool, value: false });
  },
  fenced: (t) => first(keys("fenced"), is("barrier", /^(fence|wall|hedge)$/))(t),
  // (a bus shelter has a roof, but nobody means that by shade)
  shade: (t) =>
    t.shelter_type === "public_transport" || t.public_transport || t.highway === "bus_stop"
      ? keys("shade")(t)
      : keys("shade", "covered")(t),
  lit: keys("lit"),
  // (that nobody names a brand is no proof: the engine calls it likely)
  independent: (t) => {
    const key = ["brand", "brand:wikidata", "franchise"].find((k) => t[k] && t[k] !== "no");
    return key ? { value: false, tag: `${key}=${t[key]}` } : undefined;
  },
};

export const traitFromTags = (id: TraitId, tags: Tags): TagFact | undefined => READERS[id](tags);
