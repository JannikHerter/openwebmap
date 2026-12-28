/**
 * Ask the map: the contract between the clients and `apps/ask`.
 *
 * A question becomes an `AskQuery`, by our rules or by a language model, and only our own code
 * answers a query, from stored facts. So a model never sees a place, and no place's website can
 * reach the model that reads questions. A query holds nothing about the person: where they are
 * and what "my mother" means stays with the client, which puts it in when it asks for answers.
 */

/** Properties of a place that we can check against facts. */
export const TRAITS = [
  "quiet",
  "cozy",
  "lively",
  "vegan",
  "vegetarian",
  "glutenFree",
  "halal",
  "organic",
  "regional",
  "breakfast",
  "brunch",
  "lunchMenu",
  "cake",
  "outdoorSeating",
  "beerGarden",
  "playArea",
  "kidsMenu",
  "highchair",
  "changingTable",
  "wheelchair",
  "wheelchairToilet",
  "toilets",
  "dogs",
  "wifi",
  "laptop",
  "cards",
  "cashOnly",
  "reservation",
  "takeaway",
  "delivery",
  "groups",
  "liveMusic",
  "sportsTv",
  "view",
  "parking",
  "free",
  "indoor",
  "outdoor",
  "fenced",
  "shade",
  "lit",
  "independent",
] as const;
export type TraitId = (typeof TRAITS)[number];

export const WEEKDAYS = ["mo", "tu", "we", "th", "fr", "sa", "su"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** When a place has to be open. Relative, so that the same question has the same query. */
export interface AskTime {
  day: "today" | "tomorrow" | "weekend" | Weekday;
  /** "HH:MM", or "now"; without it any time that day will do. */
  at?: string;
  /** Still open then ("until 22:00"). */
  until?: string;
  /** The kitchen has to be open too ("something warm at 11 pm"). */
  kitchen?: boolean;
  /** "ideally still open at ten": counts for the order, not for whether a place fits. */
  optional?: boolean;
}

/** ISO 4217. */
// biome-ignore format: one line
export const CURRENCIES = ["EUR", "CHF", "CZK", "DKK", "GBP", "SEK", "NOK", "ISK", "PLN", "HUF", "RON", "MDL", "RSD", "MKD", "ALL", "BAM", "TRY", "GEL", "AMD"] as const;
export type AskCurrency = (typeof CURRENCIES)[number];

export const PRICED = ["main", "coffee", "entry"] as const;

export interface AskPrice {
  max: number;
  of: (typeof PRICED)[number];
  /** The money the question speaks of; without it the money of the place asked about. */
  currency?: AskCurrency;
  /** "100 kr", "50 lei": what the question's word can mean; which one, the place asked about says. */
  among?: AskCurrency[];
  /** "ideally under €15" */
  optional?: boolean;
}

export interface AskTrait {
  id: TraitId;
  /** "if possible", "ideally": counts for the order, not for whether a place fits. */
  optional?: boolean;
  /** "no dogs", "without live music": it must not have it. */
  not?: boolean;
  /**
   * "Vegan breakfast": a diet that is said of the meal wished for. ("Breakfast, and vegan dishes"
   * are two wishes.)
   */
  ofMeal?: boolean;
}

/** What a place must not be. A kind or a name needs no proof: a place is what it is. */
export interface AskNot {
  /** OSM tags: "a museum, but no gallery". */
  find?: string[];
  /** OSM `cuisine` values: "not another pizzeria". A place that names no cuisine is unknown. */
  cuisine?: string[];
  /** Names or brands: "but not Starbucks". */
  names?: string[];
}

/** Something else that has to be close to the place ("a playground near a café"). */
export interface AskNearby {
  find: string[];
  traits: AskTrait[];
  withinM: number;
  /** It has to be open then too; without it, it only mustn't be known to be closed. */
  time?: AskTime;
  /** Counts for the order, not for whether a place fits. */
  optional?: boolean;
}

export interface AskStop {
  /** OSM tags, any of them: "amenity=restaurant", "sport=climbing". */
  find: string[];
  /** Values of the OSM key `cuisine`, any of them. */
  cuisine?: string[];
  /** Words of a dish or product, any of them, as a menu would print them. */
  dish?: string[];
  /** A name or brand the place has to have. */
  name?: string;
  not?: AskNot;
  traits: AskTrait[];
  price?: AskPrice;
  time?: AskTime;
  nearby: AskNearby[];
  /** Where this stop is, if it isn't where the others are: "breakfast in Ulm, a walk in Blaubeuren". */
  where?: AskWhere;
}

export const ASK_MODES = ["car", "bike", "walk", "transit"] as const;
export type AskMode = (typeof ASK_MODES)[number];

/** Where to look, as the question says it. */
export type AskWhere =
  /** Nothing said: the map in view. */
  | { kind: "map" }
  /** "near me" */
  | { kind: "me" }
  /** "in Ulm", "near the Minster" */
  | { kind: "place"; text: string }
  /** "on the way to my mother": an end is a place's name or the user's own words for one. */
  | { kind: "route"; to: string; from?: string; mode?: AskMode }
  /** "at most an hour by train": anywhere one gets to so fast from where they are, or `from`. */
  | { kind: "reach"; mode: AskMode; withinMin: number; from?: string };

export interface AskQuery {
  /** Usually one. Several make an outing, in their order. */
  stops: AskStop[];
  where: AskWhere;
  sort?: "distance" | "price";
  /**
   * In a question that continues another ("something closer?"): only what is closer, or costs less,
   * than the best of the answers before.
   */
  than?: "closer" | "cheaper";
  /** "back home by 7 pm": when a day out with `where.kind` "reach" ends, "HH:MM". */
  back?: string;
  /** "for two", as it was said: a price in a later question ("under 40 euros") is about all of them. */
  together?: string;
  /**
   * Demands that no fact can answer ("kosher"), in the user's words: said, not ignored, and no
   * place fits for sure then. Words of taste ("good", "nice") are left out, they aren't checks.
   */
  notUnderstood: string[];
}

/** The longest question that is read, in characters. */
export const ASK_QUESTION_MAX = 300;

export type AskParser = "rules" | "model";

export interface AskParseRequest {
  question: string;
  /** What this question follows on ("and with a terrace?"): the query, not the earlier text. */
  previous?: AskQuery;
  /** The user agreed that this question's text goes to Anthropic. */
  model?: boolean;
}

export type AskParseResponse =
  | { query: AskQuery; by: AskParser }
  /**
   * Our rules don't understand all of it. `consent`: the model could, if the user agrees;
   * the rest: not now (switched off, the day's budget or the visitor's share is used up, an
   * error, or the model says it isn't a question about places). `query` is what we did get.
   * Not a question of understanding: `outing`, a day trip or several stops, which the service
   * isn't set to answer, and `new`, a follow-up that looks for another kind of place.
   */
  | {
      query?: AskQuery;
      by: "rules";
      model: "consent" | "off" | "budget" | "visitor" | "failed" | "unrelated" | "outing" | "new";
    };

/** What the service can do here, asked once (`GET /v1/status`). */
export interface AskStatus {
  /** The box we have facts for, [west, south, east, north]. */
  area: [number, number, number, number];
  /** Whether a language model may be asked, with the user's consent. */
  model: boolean;
}

/** The longest `route.polyline` the service reads, in characters: simplify a longer way. */
export const ASK_ROUTE_MAX = 60_000;

/** Where to look, found out by the client. */
export interface AskLook {
  /** The point to look around, as [lon, lat]; on a route its start. */
  around: [number, number];
  /** At most this far from it. */
  radiusM?: number;
  /** For `where.kind` "route": the way, as an encoded polyline (6 digits), and how far off it. */
  route?: { polyline: string; withinM: number };
  /** For `where.kind` "reach": what one gets to in time. */
  reach?: AskReach;
}

export interface AskReach {
  /** On a street: the outlines of the area, as encoded polylines (6 digits). */
  rings?: string[];
  /** By public transport: the stops, and how far one can still walk from each. */
  stops?: Array<[lon: number, lat: number, radiusM: number]>;
}
/** The most stops of a reach the service reads: put those close together into one. */
export const ASK_REACH_STOPS = 1500;

export interface AskAnswerRequest extends AskLook {
  query: AskQuery;
  /** Some of the question nobody understood (its words stay with the client): nothing fits for sure. */
  unsure?: true;
  /** For stops with a `where` of their own; null for the others. */
  looks?: Array<AskLook | null>;
  /** For `than` "closer": the last stop is nearer than this. What is cheaper, the client writes into the price. */
  nearerThanM?: number;
  /** For `than`: the places compared with so far, by `AskPlace.id`. None is an answer again. */
  except?: string[];
  limit?: number;
}

export interface AskEvidence {
  source: "osm" | "overture" | "website";
  /** The page or the OSM object it says so. */
  url?: string;
  /** The words of the page, cut short; the tag for OSM. Untrusted text: never HTML. */
  quote?: string;
  /** When we read it, or when a mapper last checked it: "2026-12-24". */
  date?: string;
}

/** One wish of the question, checked for one place. */
export interface AskCheck {
  wish:
    | { type: "trait"; id: TraitId; optional?: boolean; not?: boolean }
    | { type: "open"; time: AskTime }
    | { type: "kitchen"; time: AskTime }
    | { type: "price"; price: AskPrice }
    | { type: "dish"; dish: string[] }
    | { type: "cuisine"; cuisine: string[]; not?: boolean }
    | { type: "nearby"; nearby: AskNearby };
  /**
   * `unknown`: no source says anything. With `evidence`: our sources contradict each other, or
   * what the website says isn't enough for us (gluten-free, halal). Never shown as a yes.
   */
  verdict: "yes" | "no" | "unknown";
  /**
   * With a yes that no source says in so many words, but that usually follows from what it says.
   * `kitchen`: a snack bar sells food while it is open. `always`: a playground without hours is
   * there day and night. `free`: a playground without a word about a fee costs nothing.
   * `noBrand`: OSM and Overture name chains, and none here.
   * `openEnd`: "17:00+" says when it opens, not when it closes, and it isn't long after that.
   * `noTraffic`: a park or a hotel with no big road or railway near it on the map. Shown as
   * "probably", with this reason.
   */
  likely?: "kitchen" | "always" | "free" | "noBrand" | "noTraffic" | "openEnd";
  evidence?: AskEvidence;
  /** Opening hours that day ("17:00–23:00"), a dish and its price, the place or the traffic close by. */
  detail?: {
    hours?: string;
    dish?: string;
    price?: number;
    /** The money of `price`: that of the place. */
    currency?: AskCurrency;
    place?: { name?: string; id: string; lat: number; lon: number; distanceM: number };
    /** Why it isn't quiet: so close to a big road or a railway. */
    traffic?: { by: "road" | "rail"; distanceM: number };
  };
}

export interface AskPlace {
  /** "n123", "w123", "r123" for OSM, "o<uuid>" for Overture. */
  id: string;
  /** The tag it was found by: "amenity=cafe". */
  kind: string;
  name?: string;
  lat: number;
  lon: number;
  address?: string;
  /** From `around`; on a route how far off the way. */
  distanceM: number;
  /** Not from OSM: who to credit ("Overture Maps Foundation, Meta"). */
  credit?: string;
  checks: AskCheck[];
}

export interface AskStopAnswer {
  /** Every wish is a yes. Best first. */
  fits: AskPlace[];
  /** The same, but further away than `radiusM`: only if nothing in it fits everything. */
  further?: AskPlace[];
  /** What comes closest: at least one wish is unknown or a no. */
  closest: AskPlace[];
  /** Places of the kind that were looked at. */
  looked: number;
}

export interface AskAnswer {
  stops: AskStopAnswer[];
  /** The box we have facts for, [west, south, east, north]. */
  area: [number, number, number, number];
  /** `around` isn't in it; on a route: no part of the way is. */
  outside?: true;
  /** What is paid with there, if we know. */
  currency?: AskCurrency;
}

/** The money a price is meant in, asked where `local` is paid. */
export const currencyOf = ({ currency, among }: AskPrice, local: AskCurrency | undefined) =>
  currency ?? (among && !among.some((c) => c === local) ? among[0] : local);
