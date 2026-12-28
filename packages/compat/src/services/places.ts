import { env } from "../base/env.ts";
import { first } from "../base/first.ts";
import {
  type LatLng,
  LatLngBounds,
  type LatLngBoundsLiteral,
  type LatLngLike,
  toBounds,
  toLatLng,
} from "../base/latlng.ts";
import { MVCObject, MVCObjectImpl } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import { stateOf } from "../base/state.ts";
import { spherical } from "../geometry/spherical.ts";
import { addStyles } from "../map/css.ts";
import { call, MapsRequestError, refuse, statusOf } from "./api.ts";
import {
  askSearch,
  creditLinks,
  type Found,
  formatted,
  geocoderResult,
  harmless,
  inRegion,
  isOf,
  levelOf,
  lookUp,
  searchLanguage,
} from "./photon.ts";

type Country = string | string[] | null | undefined;

interface Prediction {
  description: string;
  place_id: string;
  reference: string;
  matched_substrings: Array<{ offset: number; length: number }>;
  structured_formatting: {
    main_text: string;
    main_text_matched_substrings: Array<{ offset: number; length: number }>;
    secondary_text: string;
  };
  terms: Array<{ offset: number; value: string }>;
  types: string[];
}

/** The API's place types as tags of OpenStreetMap. (No `church`, no `subway_station`: we don't know which are.) */
export const TAGS: Record<string, string[]> = {
  accounting: ["office:accountant"],
  airport: ["aeroway:aerodrome"],
  atm: ["amenity:atm"],
  bakery: ["shop:bakery"],
  bank: ["amenity:bank"],
  bar: ["amenity:bar", "amenity:pub"],
  beauty_salon: ["shop:beauty"],
  bicycle_store: ["shop:bicycle"],
  book_store: ["shop:books"],
  bus_station: ["amenity:bus_station"],
  cafe: ["amenity:cafe"],
  campground: ["tourism:camp_site"],
  car_rental: ["amenity:car_rental"],
  car_repair: ["shop:car_repair"],
  car_wash: ["amenity:car_wash"],
  clothing_store: ["shop:clothes"],
  convenience_store: ["shop:convenience"],
  dentist: ["amenity:dentist"],
  doctor: ["amenity:doctors"],
  drugstore: ["shop:chemist", "amenity:pharmacy"],
  fire_station: ["amenity:fire_station"],
  florist: ["shop:florist"],
  food: ["amenity:restaurant", "amenity:cafe", "amenity:fast_food"],
  furniture_store: ["shop:furniture"],
  gas_station: ["amenity:fuel"],
  grocery_or_supermarket: ["shop:supermarket"],
  gym: ["leisure:fitness_centre"],
  hair_care: ["shop:hairdresser"],
  hardware_store: ["shop:hardware", "shop:doityourself"],
  hospital: ["amenity:hospital"],
  library: ["amenity:library"],
  lodging: ["tourism:hotel", "tourism:guest_house", "tourism:hostel"],
  meal_takeaway: ["amenity:fast_food"],
  movie_theater: ["amenity:cinema"],
  museum: ["tourism:museum"],
  night_club: ["amenity:nightclub"],
  park: ["leisure:park"],
  parking: ["amenity:parking"],
  pet_store: ["shop:pet"],
  pharmacy: ["amenity:pharmacy"],
  place_of_worship: ["amenity:place_of_worship"],
  police: ["amenity:police"],
  post_office: ["amenity:post_office"],
  restaurant: ["amenity:restaurant"],
  school: ["amenity:school"],
  shopping_mall: ["shop:mall"],
  store: ["shop"],
  supermarket: ["shop:supermarket"],
  taxi_stand: ["amenity:taxi"],
  tourist_attraction: ["tourism:attraction"],
  train_station: ["railway:station"],
  transit_station: ["railway:station", "amenity:bus_station"],
  university: ["amenity:university"],
  veterinary_care: ["amenity:veterinary"],
  zoo: ["tourism:zoo"],
};
/** The most telling first: a café is a `cafe` before it is `food`, and `store` says least. */
const BY_WORTH = Object.keys(TAGS)
  .reverse()
  .sort((a, b) => worth(a) - worth(b));
function worth(type: string) {
  return type === "store" ? 9 : (TAGS[type]?.length ?? 0);
}

/** Types that every place with a name has. */
const ANY = new Set(["establishment", "point_of_interest"]);
/** The tags of these types; none: all places. */
export function tagsOf(types: readonly string[]): string[] {
  const named = types.filter((t) => t && !ANY.has(t));
  const unknown = first(named, (t) => !TAGS[t]);
  if (unknown) refuse(`places of the type "${unknown}" can't be searched`);
  return named.length === types.length ? named.flatMap((t) => TAGS[t] ?? []) : [];
}

/** Wishes about what we don't know of a place. Without an answer: it would have the wrong places. */
const UNKNOWN: Record<string, string> = {
  openNow: "whether a place is open",
  opennow: "whether a place is open",
  isOpenNow: "whether a place is open",
  minPriceLevel: "prices",
  maxPriceLevel: "prices",
  priceLevels: "prices",
  minRating: "ratings",
  evSearchOptions: "a charger's plugs and power",
};
export function known(request: object) {
  for (const [option, what] of Object.entries(UNKNOWN)) {
    const wish = (request as Record<string, unknown>)[option];
    // (0: only what is free)
    if (Array.isArray(wish) ? wish.length : wish || (wish === 0 && option === "maxPriceLevel"))
      refuse(`${option}: we don't know ${what}, so a search for it isn't answered`);
  }
}

function typesOf(f: Found, level = levelOf(f)): string[] {
  const { osm_key, osm_value } = f.properties;
  if (level !== "address") return geocoderResult(f, level).types;
  const own = BY_WORTH.filter((type) =>
    TAGS[type]?.some((tag) => tag === osm_key || tag === `${osm_key}:${osm_value}`),
  );
  return own.length ? [...own, "point_of_interest", "establishment"] : geocoderResult(f).types;
}

/** The place on openstreetmap.org: our server has no page of its own for it. */
function pageOf(f: Found, itself: boolean): string {
  const { osm_type, osm_id } = itself ? f.properties : {};
  const kind = { N: "node", W: "way", R: "relation" }[osm_type ?? ""];
  const [lon, lat] = f.geometry.coordinates;
  return `https://www.openstreetmap.org/${kind && osm_id ? `${kind}/${osm_id}` : `?mlat=${lat}&mlon=${lon}#map=18/${lat}/${lon}`}`;
}

/** A place as `PlaceResult`. What isn't known isn't there: hours, prices, ratings, whether it still exists. */
export function placeResult(f: Found, level = levelOf(f)) {
  const p = f.properties;
  const base = geocoderResult(f, level);
  // (the town around a place has none of these)
  const itself = level === levelOf(f);
  const extra = (itself && p.extra) || {};
  const phone = extra.phone ?? extra["contact:phone"];
  const website = extra.website ?? extra["contact:website"];
  const street = [p.street, p.housenumber].filter(Boolean).join(" ");
  return {
    ...base,
    types: typesOf(f, level),
    name:
      (itself ? p.name || street : first(base.address_components, isOf(level))?.long_name) ||
      base.formatted_address.split(",")[0] ||
      "",
    vicinity: [itself && street, p.city].filter(Boolean).join(", "),
    adr_address: "",
    url: pageOf(f, itself),
    icon: "",
    html_attributions: creditLinks(f.credits),
    utc_offset_minutes: undefined,
    ...(phone ? { formatted_phone_number: phone, international_phone_number: phone } : {}),
    ...(website ? { website } : {}),
  };
}
export type PlaceResult = ReturnType<typeof placeResult>;

function countriesOf(restrictions: { country?: Country } | null | undefined): string[] {
  const c = restrictions?.country;
  return (Array.isArray(c) ? c : [c]).flatMap((x) => (x ? [x.toUpperCase()] : []));
}

interface Search {
  text: string;
  bias?: LatLng | undefined;
  inside?: LatLngBounds | undefined;
  countries?: string[];
  types?: string[] | undefined;
  /** `types` are about what a place is in the first place (a pharmacy isn't first a drugstore). */
  primary?: boolean;
  tags?: string[];
  limit?: number;
  language?: string | null | undefined;
  region?: string | null | undefined;
}

const LEVEL_TYPES = new Set(
  "(cities) (regions) address geocode locality sublocality postal_code country route street_address political administrative_area_level_1 administrative_area_level_2".split(
    " ",
  ),
);

/** What a place is in the first place. (`political` stands before what kind of area it is.) */
export const mainType = (types: string[]) => first(types, (t) => t !== "political");

/** `types` of an autocomplete, as what of our results fits. */
function fits(f: Found, types: string[] | undefined, primary = false): boolean {
  if (!types?.length) return true;
  const level = levelOf(f);
  const poi = level === "address" && !f.properties.housenumber ? true : !!f.properties.osm_key;
  return types.some((t) => {
    if (t === "(cities)" || (t === "locality" && !primary))
      return level === "city" || level === "district";
    if (t === "(regions)")
      return ["city", "district", "county", "state", "country", "postcode"].includes(level);
    if (t === "address") return level === "address" || level === "street";
    if (t === "geocode") return true;
    // (no place is this in the first place: for `primary`, too, it means any with a name)
    if (ANY.has(t)) return level === "address" && poi && !!f.properties.name;
    return primary ? mainType(typesOf(f)) === t : typesOf(f).includes(t);
  });
}

export async function search(s: Search): Promise<Found[]> {
  tagsOf((s.types ?? []).filter((t) => !LEVEL_TYPES.has(t)));
  const url = new URL("/v0/search", env.origin);
  url.searchParams.set("q", s.text);
  const narrowed = !!s.countries?.length || !!s.types?.length;
  url.searchParams.set("limit", String(narrowed ? 20 : Math.max(10, s.limit ?? 5)));
  const lang = searchLanguage(s.language ?? undefined);
  if (lang) url.searchParams.set("lang", lang);
  if (s.bias) {
    url.searchParams.set("lat", String(s.bias.lat()));
    url.searchParams.set("lon", String(s.bias.lng()));
  }
  if (s.inside) {
    const b = s.inside.toJSON();
    url.searchParams.set("bbox", [b.west, b.south, b.east, b.north].join(","));
  }
  for (const tag of s.tags ?? []) url.searchParams.append("osm_tag", tag);
  const features = await askSearch(`${url.pathname}${url.search}`, {});
  const fitting = features.filter(
    (f) =>
      (!s.countries?.length ||
        s.countries.includes((f.properties.countrycode ?? "").toUpperCase())) &&
      fits(f, s.types, s.primary) &&
      // (a circle: the search only knows its box)
      (!s.inside ||
        s.inside.contains({ lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] })),
  );
  return inRegion(fitting, s.region).slice(0, s.limit ?? 5);
}

/** What is near a place, the nearest first. */
export async function around(s: {
  centre: LatLng;
  radius: number;
  text?: string;
  tags: string[];
  box?: LatLngBounds | undefined;
  limit?: number;
  language?: string | null | undefined;
}): Promise<Found[]> {
  const { centre, box } = s;
  const radius = Math.min(50_000, s.radius || 50_000);
  const near = (f: Found) => {
    const [lng, lat] = f.geometry.coordinates;
    return spherical.computeDistanceBetween(centre, { lat, lng });
  };
  const within = (found: Found[]) =>
    found
      .filter((f) => (box ? box.contains(placeResult(f).geometry.location) : near(f) <= radius))
      .sort((a, b) => near(a) - near(b))
      .slice(0, s.limit ?? 20);
  if (s.text) return within(await search({ ...s, text: s.text, bias: centre, limit: 50 }));
  const url = new URL("/v0/reverse", env.origin);
  url.searchParams.set("lat", String(centre.lat()));
  url.searchParams.set("lon", String(centre.lng()));
  url.searchParams.set("radius", String(Math.max(0.1, radius / 1000)));
  url.searchParams.set("limit", "50");
  const lang = searchLanguage(s.language ?? undefined);
  if (lang) url.searchParams.set("lang", lang);
  for (const tag of s.tags) url.searchParams.append("osm_tag", tag);
  const features = await askSearch(`${url.pathname}${url.search}`, {});
  return within(features.filter((f) => !!f.properties.name));
}

/** Where in `text` the words of the query are. */
function matched(text: string, query: string) {
  const lower = text.toLowerCase();
  return harmless(query)
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
    .flatMap((word) => {
      const offset = lower.indexOf(word);
      return offset >= 0 ? [{ offset, length: word.length }] : [];
    })
    .filter((m, i, all) => all.findIndex((n) => n.offset === m.offset) === i)
    .sort((a, b) => a.offset - b.offset);
}

export function prediction(f: Found, query: string): Prediction {
  const place = placeResult(f);
  const main = place.name;
  const secondary = place.formatted_address
    .split(", ")
    .filter((part) => part !== main)
    .join(", ");
  const description = [main, secondary].filter(Boolean).join(", ");
  let offset = 0;
  return {
    description,
    place_id: place.place_id,
    reference: place.place_id,
    matched_substrings: matched(description, query),
    structured_formatting: {
      main_text: main,
      main_text_matched_substrings: matched(main, query),
      secondary_text: secondary,
    },
    terms: description.split(", ").map((value) => {
      const term = { offset, value };
      offset += value.length + 2;
      return term;
    }),
    types: place.types,
  };
}

interface Bias {
  bounds?: LatLngBounds | LatLngBoundsLiteral | null;
  location?: LatLngLike | null;
  radius?: number;
  locationBias?: unknown;
  locationRestriction?: unknown;
  strictBounds?: boolean;
  language?: string | null;
  region?: string | null;
}

export function centreOf(area: unknown): LatLng | undefined {
  const a = area as { center?: LatLngLike; getCenter?(): LatLng } | string | null | undefined;
  if (!a || typeof a === "string") return undefined;
  return toLatLng(a) ?? toBounds(a)?.getCenter() ?? toLatLng(a.center) ?? toLatLng(a.getCenter?.());
}

export const biasOf = (b: Bias) =>
  toLatLng(b.location) ??
  toBounds(b.bounds)?.getCenter() ??
  centreOf(b.locationBias) ??
  centreOf(b.locationRestriction);

/** Only what is in here. A circle is one with `contains` of its own. */
class Round extends LatLngBounds {
  readonly centre: LatLng;
  readonly radius: number;
  constructor(centre: LatLng, radius: number) {
    super();
    this.centre = centre;
    this.radius = radius;
    for (const to of [0, 90, 180, 270]) this.extend(spherical.computeOffset(centre, radius, to));
  }
  override contains(at: LatLngLike): boolean {
    const point = toLatLng(at);
    return !!point && spherical.computeDistanceBetween(this.centre, point) <= this.radius;
  }
}
export function insideOf(b: Bias): LatLngBounds | undefined {
  const area = b.locationRestriction as { radius?: number; getRadius?(): number } | null;
  const box = toBounds(area) ?? (b.strictBounds ? toBounds(b.bounds) : undefined);
  if (box) return box;
  const centre = centreOf(area) ?? (b.strictBounds ? toLatLng(b.location) : undefined);
  const radius = Number(area?.radius ?? area?.getRadius?.() ?? b.radius);
  return centre && radius > 0 ? new Round(centre, radius) : undefined;
}

/** `google.maps.places.AutocompleteService` */
export class AutocompleteServiceImpl {
  _init() {}
  getPlacePredictions(
    request: Bias & {
      input: string;
      types?: string[];
      componentRestrictions?: { country?: Country };
    },
    callback?: ((predictions: Prediction[] | null, status: string) => void) | null,
  ): Promise<{ predictions: Prediction[] }> {
    const input = String(request?.input ?? "").trim();
    const work = input
      ? search({
          text: input,
          bias: biasOf(request),
          inside: insideOf(request),
          countries: countriesOf(request.componentRestrictions),
          types: request.types,
          language: request.language,
          region: request.region,
        }).then((found) => found.map((f) => prediction(f, input)))
      : Promise.resolve([]);
    const answer = work.then(
      (predictions) => {
        const status = input ? (predictions.length ? "OK" : "ZERO_RESULTS") : "INVALID_REQUEST";
        call(callback, predictions.length ? predictions : status === "OK" ? [] : null, status);
        return { predictions };
      },
      (error: unknown) => {
        const status = statusOf(error);
        call(callback, null, status);
        throw new MapsRequestError("PLACES_AUTOCOMPLETE", status);
      },
    );
    if (callback) answer.catch(() => {});
    return answer;
  }
  getQueryPredictions(
    request: Bias & { input: string },
    callback: (predictions: Prediction[] | null, status: string) => void,
  ) {
    this.getPlacePredictions(request, callback).catch(() => {});
  }
}
export const AutocompleteService = publish(AutocompleteServiceImpl, "AutocompleteService");

export class AutocompleteSessionTokenImpl {
  _init() {}
}
export const AutocompleteSessionToken = publish(
  AutocompleteSessionTokenImpl,
  "AutocompleteSessionToken",
);

type Results = (results: PlaceResult[] | null, status: string, pagination?: object) => void;

/** `google.maps.places.PlacesService` */
export class PlacesServiceImpl {
  /** Where the credits stand when a site shows results without a map. */
  private place: HTMLElement | undefined;
  _init(attribution?: unknown) {
    if (attribution instanceof HTMLElement) this.place = attribution;
  }

  textSearch(
    request: Bias & { query?: string; type?: string; types?: string[] },
    callback: Results,
  ) {
    const types = request.type ? [request.type] : (request.types ?? []);
    this._answer(request, callback, async () =>
      search({
        text: String(request.query ?? types[0] ?? ""),
        bias: biasOf(request),
        inside: insideOf(request),
        limit: 20,
        tags: tagsOf(types),
        language: request.language,
        region: request.region,
      }),
    );
  }

  nearbySearch(
    request: Bias & {
      keyword?: string;
      name?: string;
      type?: string;
      types?: string[];
      rankBy?: number;
    },
    callback: Results,
  ) {
    const box = toBounds(request.bounds);
    const centre = toLatLng(request.location) ?? box?.getCenter();
    if (!centre) {
      call(callback, null, "INVALID_REQUEST");
      return;
    }
    const types = request.type ? [request.type] : (request.types ?? []);
    this._answer(request, callback, async () =>
      around({
        centre,
        radius: Number(request.radius ?? 0),
        text: [request.keyword, request.name].filter(Boolean).join(" "),
        tags: tagsOf(types),
        box,
        language: request.language,
      }),
    );
  }

  findPlaceFromQuery(request: Bias & { query: string }, callback: Results) {
    this._answer(request, callback, async () =>
      search({
        text: String(request.query ?? ""),
        bias: biasOf(request),
        limit: 1,
        language: request.language,
        region: request.region,
      }),
    );
  }
  findPlaceFromPhoneNumber(request: object, callback: Results) {
    this._answer(request, callback, async () =>
      refuse("searching a place by its phone number isn't available"),
    );
  }

  getDetails(
    request: { placeId?: string; reference?: string; fields?: string[]; language?: string | null },
    callback: (place: PlaceResult | null, status: string) => void,
  ) {
    const id = request?.placeId ?? request?.reference;
    if (!id) {
      call(callback, null, "INVALID_REQUEST");
      return;
    }
    lookUp(id, request.language).then(
      (place) => {
        this._credit(place?.found);
        const result = place ? placeResult(place.found, place.level) : null;
        call(callback, result, result ? "OK" : "NOT_FOUND");
      },
      (error: unknown) => call(callback, null, statusOf(error)),
    );
  }

  _credit(found: Found | undefined) {
    if (this.place && found) credit(this.place, found);
  }
  _answer(request: object, callback: Results, find: () => Promise<Found[]>) {
    const pagination = { hasNextPage: false, nextPage() {} };
    const work = async () => {
      known(request ?? {});
      return find();
    };
    work().then(
      (found) => {
        this._credit(found[0]);
        const results = found.map((f) => placeResult(f));
        call(callback, results, results.length ? "OK" : "ZERO_RESULTS", pagination);
      },
      (error: unknown) => call(callback, null, statusOf(error), pagination),
    );
  }
}
export const PlacesService = publish(PlacesServiceImpl, "PlacesService");

/** The credits of what was found, as one line of links at the end of `parent`. */
function credit(parent: HTMLElement, f: Found) {
  first([...parent.children], (el) => el.className === "owm-credit-list")?.remove();
  const line = parent.ownerDocument.createElement("div");
  line.className = "owm-credit-list";
  line.innerHTML = creditLinks(f.credits).join(" · ") || "© OpenStreetMap";
  parent.append(line);
}

/** After the last key, before we ask: our search takes about this long too. */
const PAUSE_MS = 150;

const lists = new Set<Suggestions>();

/** The list under a text field, for `Autocomplete` and `SearchBox`. */
export class Suggestions {
  readonly input: HTMLInputElement;
  private readonly box: HTMLElement;
  private readonly find: (text: string) => Promise<Found[]>;
  private readonly picked: (found: Found[] | undefined, text: string) => void;
  private list: Found[] = [];
  private at = -1;
  private typed = "";
  private asked = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** What the field says since something was chosen: Enter then sends the form, no new choice. */
  private chosen: string | undefined;
  private readonly follow = () => this.place();

  constructor(
    input: HTMLInputElement,
    find: (text: string) => Promise<Found[]>,
    picked: (found: Found[] | undefined, text: string) => void,
  ) {
    // the lists of fields a site has taken off the page meanwhile (they come back with the field)
    for (const old of lists)
      if (!old.input.isConnected) {
        old.close();
        old.box.remove();
        lists.delete(old);
      }
    lists.add(this);
    this.input = input;
    this.find = find;
    this.picked = picked;
    const doc = input.ownerDocument;
    addStyles(doc.body);
    this.box = doc.createElement("div");
    this.box.className = "pac-container pac-logo";
    this.box.style.display = "none";
    this.box.setAttribute("role", "listbox");
    this.box.id = `owm-pac-${Math.random().toString(36).slice(2, 8)}`;
    doc.body.append(this.box);
    input.autocomplete = "off";
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-controls", this.box.id);
    input.classList.add("pac-target-input");
    input.addEventListener("input", () => this.type());
    input.addEventListener("focus", () => this.list.length && this.open());
    input.addEventListener("blur", () => this.close());
    input.addEventListener("keydown", (e) => this.key(e));
    // (before the field loses the focus)
    this.box.addEventListener("mousedown", (e) => e.preventDefault());
  }

  private type() {
    this.typed = this.input.value;
    clearTimeout(this.timer);
    const text = this.typed.trim();
    const mine = ++this.asked;
    if (!text) {
      this.show([]);
      return;
    }
    this.timer = setTimeout(() => {
      this.find(text).then(
        (found) => {
          if (mine === this.asked) this.show(found);
        },
        () => {
          if (mine === this.asked) this.show([]);
        },
      );
    }, PAUSE_MS);
  }

  private show(found: Found[]) {
    this.list = found;
    this.at = -1;
    const doc = this.input.ownerDocument;
    this.box.replaceChildren(
      ...found.map((f, i) => {
        const p = prediction(f, this.typed);
        const item = doc.createElement("div");
        item.className = "pac-item";
        item.id = `${this.box.id}-${i}`;
        item.setAttribute("role", "option");
        const icon = doc.createElement("span");
        icon.className = "pac-icon pac-icon-marker";
        const query = doc.createElement("span");
        query.className = "pac-item-query";
        let from = 0;
        const { main_text, main_text_matched_substrings: marks } = p.structured_formatting;
        for (const m of marks) {
          if (m.offset < from) continue;
          query.append(main_text.slice(from, m.offset));
          const bold = doc.createElement("span");
          bold.className = "pac-matched";
          bold.textContent = main_text.slice(m.offset, m.offset + m.length);
          query.append(bold);
          from = m.offset + m.length;
        }
        query.append(main_text.slice(from));
        const rest = doc.createElement("span");
        rest.textContent = p.structured_formatting.secondary_text;
        item.append(icon, query, rest);
        item.addEventListener("click", () => this.pick(i));
        return item;
      }),
    );
    if (found[0]) credit(this.box, found[0]);
    if (found.length && this.focused()) this.open();
    else this.close();
  }

  /** (In a shadow tree the document names the tree's host.) */
  private focused(): boolean {
    return (this.input.getRootNode() as Document | ShadowRoot).activeElement === this.input;
  }
  private open() {
    const doc = this.input.ownerDocument;
    if (!this.box.isConnected) {
      doc.body.append(this.box);
      lists.add(this);
    }
    doc.defaultView?.addEventListener("resize", this.follow);
    doc.addEventListener("scroll", this.follow, { capture: true, passive: true });
    this.box.style.display = "";
    this.input.setAttribute("aria-expanded", "true");
    this.place();
  }
  private close() {
    const doc = this.input.ownerDocument;
    doc.defaultView?.removeEventListener("resize", this.follow);
    doc.removeEventListener("scroll", this.follow, { capture: true });
    this.box.style.display = "none";
    this.input.setAttribute("aria-expanded", "false");
  }
  private place() {
    if (this.box.style.display === "none") return;
    const r = this.input.getBoundingClientRect();
    const win = this.input.ownerDocument.defaultView as Window;
    this.box.style.left = `${r.left + win.scrollX}px`;
    this.box.style.top = `${r.bottom + win.scrollY}px`;
    this.box.style.width = `${r.width}px`;
  }

  private key(e: KeyboardEvent) {
    const items = [...this.box.querySelectorAll(".pac-item")];
    const open = this.box.style.display !== "none";
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && items.length) {
      e.preventDefault();
      if (!open) this.open();
      const n = items.length + 1;
      this.at = ((this.at + 1 + (e.key === "ArrowDown" ? 1 : -1) + n) % n) - 1;
      items.forEach((item, i) => {
        item.classList.toggle("pac-item-selected", i === this.at);
        item.setAttribute("aria-selected", String(i === this.at));
      });
      if (this.at < 0) this.input.removeAttribute("aria-activedescendant");
      else this.input.setAttribute("aria-activedescendant", `${this.box.id}-${this.at}`);
      const f = this.list[this.at];
      this.input.value = f ? prediction(f, "").description : this.typed;
    } else if (e.key === "Enter") {
      if (open && this.at >= 0) this.pick(this.at);
      else if (this.input.value !== this.chosen) {
        clearTimeout(this.timer);
        this.asked++;
        this.close();
        this.picked(undefined, this.input.value);
      }
    } else if (e.key === "Escape") this.close();
    else if (e.key === "Tab" && open && this.at >= 0) this.pick(this.at);
  }

  private pick(i: number) {
    const f = this.list[i];
    if (!f) return;
    this.input.value = prediction(f, "").description;
    this.typed = this.input.value;
    this.chosen = this.typed;
    this.close();
    this.list = [];
    this.picked([f], this.input.value);
  }
}

/** `google.maps.places.Autocomplete` */
export class AutocompleteImpl extends MVCObjectImpl {
  override _init(input: HTMLInputElement, options?: Record<string, unknown> | null) {
    if (!input || typeof input !== "object" || !("value" in input))
      throw new Error("InvalidValueError: not an instance of HTMLInputElement");
    this.setValues(options);
    stateOf(this).suggestions = new Suggestions(
      input,
      (text) =>
        search({
          text,
          bias: biasOf({ bounds: this.getBounds() ?? null }),
          inside: insideOf({
            bounds: this.getBounds() ?? null,
            strictBounds: !!this.get("strictBounds"),
          }),
          countries: countriesOf(this.get("componentRestrictions") as { country?: Country }),
          types: this.get("types") as string[] | undefined,
        }),
      (found, text) => {
        const f = found?.[0];
        // like the API: Enter without a choice gives a place with only a name
        this.set("place", f ? placeResult(f) : { name: text });
      },
    );
  }
  getPlace(): PlaceResult | { name: string } | undefined {
    return this.get("place") as PlaceResult | undefined;
  }
  getBounds(): LatLngBounds | undefined {
    return toBounds(this.get("bounds"));
  }
  setBounds(bounds: LatLngBounds | LatLngBoundsLiteral | null) {
    this.set("bounds", toBounds(bounds));
  }
  getFields(): string[] | undefined {
    return this.get("fields") as string[] | undefined;
  }
  setFields(fields: string[] | null) {
    this.set("fields", fields);
  }
  setComponentRestrictions(restrictions: { country?: Country } | null) {
    this.set("componentRestrictions", restrictions);
  }
  setTypes(types: string[] | null) {
    this.set("types", types);
  }
  setOptions(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }
}
export const Autocomplete = publish(AutocompleteImpl, "Autocomplete", MVCObject);

/** `google.maps.places.SearchBox` */
export class SearchBoxImpl extends MVCObjectImpl {
  override _init(input: HTMLInputElement, options?: Record<string, unknown> | null) {
    this.setValues(options);
    const find = (text: string, limit: number) =>
      search({ text, bias: this.getBounds()?.getCenter(), limit });
    stateOf(this).suggestions = new Suggestions(
      input,
      (text) => find(text, 5),
      (found, text) => {
        const done = (list: Found[]) =>
          this.set(
            "places",
            list.map((f) => placeResult(f)),
          );
        if (found) done(found);
        else if (text.trim())
          find(text, 20).then(done, () => {
            done([]);
          });
      },
    );
  }
  getPlaces(): PlaceResult[] | undefined {
    return this.get("places") as PlaceResult[] | undefined;
  }
  getBounds(): LatLngBounds | undefined {
    return toBounds(this.get("bounds"));
  }
  setBounds(bounds: LatLngBounds | LatLngBoundsLiteral | null) {
    this.set("bounds", toBounds(bounds));
  }
}
export const SearchBox = publish(SearchBoxImpl, "SearchBox", MVCObject);

export const PlacesServiceStatus = {
  OK: "OK",
  UNKNOWN_ERROR: "UNKNOWN_ERROR",
  OVER_QUERY_LIMIT: "OVER_QUERY_LIMIT",
  REQUEST_DENIED: "REQUEST_DENIED",
  INVALID_REQUEST: "INVALID_REQUEST",
  ZERO_RESULTS: "ZERO_RESULTS",
  NOT_FOUND: "NOT_FOUND",
} as const;
export const RankBy = { PROMINENCE: 0, DISTANCE: 1 } as const;
export const BusinessStatus = {
  FUTURE_OPENING: "FUTURE_OPENING",
  CLOSED_PERMANENTLY: "CLOSED_PERMANENTLY",
  CLOSED_TEMPORARILY: "CLOSED_TEMPORARILY",
  OPERATIONAL: "OPERATIONAL",
} as const;

export const oldPlaces = {
  Autocomplete,
  AutocompleteService,
  AutocompleteSessionToken,
  PlacesService,
  SearchBox,
  PlacesServiceStatus,
  RankBy,
  BusinessStatus,
};
export { formatted };
