import { type LatLng, type LatLngLike, toLatLng } from "../base/latlng.ts";
import { spherical } from "../geometry/spherical.ts";
import { addStyles } from "../map/css.ts";
import { Base } from "../overlays/advancedMarker.ts";
import { MapsRequestError, statusOf } from "./api.ts";
import { type Found, idOf, lookUp } from "./photon.ts";
import {
  around,
  biasOf,
  centreOf,
  insideOf,
  known,
  mainType,
  oldPlaces,
  type PlaceResult,
  placeResult,
  prediction,
  Suggestions,
  search,
  tagsOf,
} from "./places.ts";

/**
 * The places classes for sites that began after March 2025: they get these instead of
 * `Autocomplete` and `PlacesService`. The same search answers both.
 */

/** What a place can tell, by the API's names. Other fields it knows are `null` with us. */
const FIELDS: Record<string, (p: PlaceResult, f: Found) => unknown> = {
  addressComponents: (p) =>
    p.address_components.map((c) => ({
      longText: c.long_name,
      shortText: c.short_name,
      types: c.types,
    })),
  adrFormatAddress: () => null,
  attributions: (_, f) => (f.credits ?? []).map((c) => ({ provider: c.name, providerURI: c.url })),
  businessStatus: () => null,
  displayName: (p) => p.name,
  displayNameLanguageCode: () => null,
  editorialSummary: () => null,
  formattedAddress: (p) => p.formatted_address,
  googleMapsURI: (p) => p.url,
  iconBackgroundColor: () => null,
  internationalPhoneNumber: (p) => p.formatted_phone_number ?? null,
  location: (p) => p.geometry.location,
  nationalPhoneNumber: (p) => p.formatted_phone_number ?? null,
  openingHours: () => null,
  photos: () => [],
  plusCode: () => null,
  postalAddress: () => null,
  priceLevel: () => null,
  primaryType: (p) => mainType(p.types) ?? null,
  primaryTypeDisplayName: () => null,
  rating: () => null,
  regularOpeningHours: () => null,
  reviews: () => [],
  shortFormattedAddress: (p) => p.vicinity || p.formatted_address,
  svgIconMaskURI: () => null,
  types: (p) => p.types,
  userRatingCount: () => null,
  utcOffsetMinutes: () => null,
  viewport: (p) => p.geometry.viewport,
  websiteURI: (p) => p.website ?? null,
};

/** The promise of these classes fails with an error that has a `code`. */
const failed = (service: string) => (error: unknown) => {
  throw error instanceof MapsRequestError ? error : new MapsRequestError(service, statusOf(error));
};

interface Area {
  locationBias?: unknown;
  locationRestriction?: unknown;
}

/** `google.maps.places.Place` */
export class Place {
  readonly id: string;
  requestedLanguage: string | null;
  requestedRegion: string | null;
  constructor(options: { id: string; requestedLanguage?: string; requestedRegion?: string }) {
    if (!options?.id) throw new Error("InvalidValueError: in property id: not a string");
    this.id = options.id;
    this.requestedLanguage = options.requestedLanguage ?? null;
    this.requestedRegion = options.requestedRegion ?? null;
  }
  get resourceName(): string {
    return `places/${this.id}`;
  }

  async fetchFields(options: { fields: Iterable<string> }): Promise<{ place: Place }> {
    const place = await lookUp(this.id, this.requestedLanguage).catch(failed("PLACES_GET_PLACE"));
    if (!place) throw new MapsRequestError("PLACES_GET_PLACE", "NOT_FOUND");
    fill(this, place.found, options.fields, placeResult(place.found, place.level));
    return { place: this };
  }
  /** (We hand no opening hours on yet: `undefined` is the API's word for "not known".) */
  async getNextOpeningTime(): Promise<Date | undefined> {
    return undefined;
  }
  async isOpen(): Promise<boolean | undefined> {
    return undefined;
  }
  toJSON() {
    return { id: this.id, ...values.get(this) };
  }

  static async searchByText(
    request: Area & {
      textQuery?: string;
      query?: string;
      fields: string[];
      includedType?: string;
      maxResultCount?: number;
      language?: string;
      region?: string;
    },
  ): Promise<{ places: Place[] }> {
    const asked = { ...request };
    const find = async () => {
      known(request);
      return search({
        text: String(request.textQuery ?? request.query ?? request.includedType ?? ""),
        bias: biasOf(request),
        inside: insideOf(request),
        limit: Math.min(20, request.maxResultCount ?? 20),
        tags: tagsOf(request.includedType ? [request.includedType] : []),
        language: request.language,
        region: request.region,
      });
    };
    const found = await find().catch(failed("PLACES_SEARCH_TEXT"));
    return { places: found.map((f) => placeOf(f, asked)) };
  }

  static async searchNearby(request: {
    fields: string[];
    locationRestriction: { center?: LatLngLike; radius?: number; getRadius?(): number };
    includedTypes?: string[];
    includedPrimaryTypes?: string[];
    excludedTypes?: string[];
    excludedPrimaryTypes?: string[];
    maxResultCount?: number;
    language?: string;
  }): Promise<{ places: Place[] }> {
    const area = request.locationRestriction;
    const centre = centreOf(area);
    if (!centre) throw new MapsRequestError("PLACES_NEARBY_SEARCH", "INVALID_REQUEST");
    const types = request.includedTypes ?? [];
    const mainly = request.includedPrimaryTypes ?? [];
    const not = request.excludedTypes ?? [];
    const notMainly = request.excludedPrimaryTypes ?? [];
    const asked = { ...request };
    const find = async () => {
      known(request);
      tagsOf([...not, ...notMainly, ...mainly]);
      const near = await around({
        centre,
        radius: Number(area.radius ?? area.getRadius?.() ?? 0),
        tags: tagsOf(types.length ? types : mainly),
        limit: 50,
        language: request.language,
      });
      return near
        .filter((f) => {
          const own = placeResult(f).types;
          const main = mainType(own) ?? "";
          return (
            (!mainly.length || mainly.includes(main)) &&
            !own.some((t) => not.includes(t)) &&
            !notMainly.includes(main)
          );
        })
        .slice(0, Math.min(20, request.maxResultCount ?? 20));
    };
    const found = await find().catch(failed("PLACES_NEARBY_SEARCH"));
    return { places: found.map((f) => placeOf(f, asked)) };
  }
}

/** The fields a site asked for, by place. One it didn't ask for is `undefined`, as documented. */
const values = new WeakMap<Place, Record<string, unknown>>();
function fill(
  place: Place,
  f: Found,
  fields: Iterable<string> | undefined,
  result = placeResult(f),
) {
  const names = new Set(fields ?? []);
  const own = values.get(place) ?? {};
  for (const [name, read] of Object.entries(FIELDS))
    if (names.has("*") || names.has(name)) own[name] = read(result, f);
  for (const name of names) if (!(name in own) && name !== "id" && name !== "*") own[name] = null;
  values.set(place, own);
}
for (const name of Object.keys(FIELDS))
  Object.defineProperty(Place.prototype, name, {
    configurable: true,
    enumerable: true,
    get(this: Place) {
      return values.get(this)?.[name];
    },
  });
/** What a site asked in, so that more about a place comes in the same language. (A copy: it may change its request.) */
interface Asked {
  language?: string | null | undefined;
  region?: string | null | undefined;
}
const newPlace = (id: string, { language, region }: Asked) =>
  new Place({
    id,
    ...(language ? { requestedLanguage: language } : {}),
    ...(region ? { requestedRegion: region } : {}),
  });
function placeOf(f: Found, request: Asked & { fields?: Iterable<string> }): Place {
  const place = newPlace(idOf(f), request);
  if (request.fields) fill(place, f, request.fields);
  return place;
}

class StringRange {
  readonly startOffset: number;
  readonly endOffset: number;
  constructor(startOffset: number, endOffset: number) {
    this.startOffset = startOffset;
    this.endOffset = endOffset;
  }
}

class FormattableText {
  readonly text: string;
  readonly matches: StringRange[];
  constructor(text: string, matches: Array<{ offset: number; length: number }> = []) {
    this.text = text;
    this.matches = matches.map((m) => new StringRange(m.offset, m.offset + m.length));
  }
  toString() {
    return this.text;
  }
}

/** `google.maps.places.PlacePrediction` */
class PlacePrediction {
  readonly placeId: string;
  readonly text: FormattableText;
  readonly mainText: FormattableText;
  readonly secondaryText: FormattableText | null;
  readonly types: string[];
  readonly distanceMeters: number | null;
  private readonly asked: Asked;
  constructor(f: Found, query: string, origin: LatLng | undefined, asked: Asked) {
    this.asked = asked;
    const p = prediction(f, query);
    const { main_text, main_text_matched_substrings, secondary_text } = p.structured_formatting;
    this.placeId = p.place_id;
    this.text = new FormattableText(p.description, p.matched_substrings);
    this.mainText = new FormattableText(main_text, main_text_matched_substrings);
    this.secondaryText = secondary_text ? new FormattableText(secondary_text) : null;
    this.types = p.types;
    const [lng, lat] = f.geometry.coordinates;
    this.distanceMeters = origin
      ? Math.round(spherical.computeDistanceBetween(origin, { lat, lng }))
      : null;
  }
  toPlace(): Place {
    return newPlace(this.placeId, this.asked);
  }
}

interface AutocompleteRequest extends Area {
  input: string;
  origin?: LatLngLike | null;
  includedPrimaryTypes?: string[] | null;
  includedRegionCodes?: string[] | null;
  language?: string | null;
  region?: string | null;
}
const suggest = (r: AutocompleteRequest) =>
  search({
    text: r.input.trim(),
    bias: biasOf(r) ?? toLatLng(r.origin),
    inside: insideOf(r),
    countries: (r.includedRegionCodes ?? []).map((c) => c.toUpperCase()),
    types: r.includedPrimaryTypes ?? undefined,
    primary: true,
    language: r.language,
    region: r.region,
  });

/** `google.maps.places.AutocompleteSuggestion` */
export class AutocompleteSuggestion {
  readonly placePrediction: PlacePrediction;
  constructor(placePrediction: PlacePrediction) {
    this.placePrediction = placePrediction;
  }
  static async fetchAutocompleteSuggestions(
    request: AutocompleteRequest,
  ): Promise<{ suggestions: AutocompleteSuggestion[] }> {
    const input = String(request?.input ?? "");
    const asked = { ...request };
    if (!input.trim()) return { suggestions: [] };
    const found = await suggest({ ...request, input }).catch(failed("PLACES_AUTOCOMPLETE"));
    const origin = toLatLng(request.origin);
    return {
      suggestions: found.map(
        (f) => new AutocompleteSuggestion(new PlacePrediction(f, input, origin, asked)),
      ),
    };
  }
}

class PlacePredictionSelectEvent extends Event {
  readonly placePrediction: PlacePrediction;
  constructor(placePrediction: PlacePrediction) {
    super("gmp-select", { bubbles: true });
    this.placePrediction = placePrediction;
  }
}
/** (The event of this element's first version: pages written for it still wait for it.) */
class PlaceSelectEvent extends Event {
  readonly place: Place;
  constructor(place: Place) {
    super("gmp-placeselect", { bubbles: true });
    this.place = place;
  }
}

const ELEMENT_CSS = `
:host{display:block;box-sizing:border-box;font:400 16px Roboto,Arial,sans-serif;color:#202124;background:#fff;border:1px solid #747775;border-radius:4px}
:host([hidden]){display:none}
input{box-sizing:border-box;width:100%;height:100%;min-height:40px;margin:0;padding:8px 12px;border:0;border-radius:inherit;background:none;color:inherit;font:inherit}`;

/** `google.maps.places.PlaceAutocompleteElement`: a text field with a list, as an element. */
export class PlaceAutocompleteElement extends Base {
  static formAssociated = true;
  static observedAttributes = ["placeholder", "disabled", "included-region-codes"];
  includedPrimaryTypes: string[] | null = null;
  includedRegionCodes: string[] | null = null;
  locationBias: unknown = null;
  locationRestriction: unknown = null;
  origin: LatLngLike | null = null;
  requestedLanguage: string | null = null;
  requestedRegion: string | null = null;
  private readonly field: HTMLInputElement;
  private readonly internals: ElementInternals | undefined;

  constructor(
    options?: {
      componentRestrictions?: { country?: string | string[] };
      types?: string[];
    } & Record<string, unknown>,
  ) {
    super();
    const doc = this.ownerDocument;
    const tree = this.attachShadow({ mode: "open" });
    const style = doc.createElement("style");
    style.textContent = ELEMENT_CSS;
    this.field = doc.createElement("input");
    this.field.type = "text";
    this.field.setAttribute("part", "input");
    tree.append(style, this.field);
    this.internals = this.attachInternals?.();
    this.field.addEventListener("input", () => this.internals?.setFormValue?.(this.value));
    // a list outside this element's own tree, so that nothing cuts it off
    addStyles(doc.head ?? doc);
    new Suggestions(
      this.field,
      (input) =>
        suggest({
          input,
          origin: this.origin,
          locationBias: this.locationBias,
          locationRestriction: this.locationRestriction,
          includedPrimaryTypes: this.includedPrimaryTypes,
          includedRegionCodes: this.includedRegionCodes,
          language: this.requestedLanguage,
          region: this.requestedRegion,
        }),
      (found, text) => {
        const f = found?.[0];
        if (!f) return;
        this.internals?.setFormValue?.(text);
        const p = new PlacePrediction(f, text, toLatLng(this.origin), {
          language: this.requestedLanguage,
          region: this.requestedRegion,
        });
        this.dispatchEvent(new PlacePredictionSelectEvent(p));
        this.dispatchEvent(new PlaceSelectEvent(p.toPlace()));
      },
    );
    // (the first version named its options like `Autocomplete`)
    const { componentRestrictions, types, ...rest } = options ?? {};
    const country = componentRestrictions?.country;
    if (country) this.includedRegionCodes = [country].flat();
    if (types) this.includedPrimaryTypes = types;
    Object.assign(this, rest);
  }

  attributeChangedCallback(name: string, _old: string | null, value: string | null) {
    if (name === "placeholder") this.field.placeholder = value ?? "";
    else if (name === "disabled") this.field.disabled = value !== null;
    else this.includedRegionCodes = value?.split(/[\s,]+/).filter(Boolean) ?? null;
  }
  get value(): string {
    return this.field.value;
  }
  set value(value: string | null) {
    this.field.value = value ?? "";
    this.internals?.setFormValue?.(this.value);
  }
  get placeholder(): string | null {
    return this.field.placeholder || null;
  }
  set placeholder(value: string | null) {
    this.field.placeholder = value ?? "";
  }
  get disabled(): boolean {
    return this.field.disabled;
  }
  set disabled(value: boolean | null) {
    this.field.disabled = !!value;
  }
  get name(): string | null {
    return this.getAttribute("name");
  }
  set name(value: string | null) {
    if (value === null) this.removeAttribute("name");
    else this.setAttribute("name", value);
  }
  override focus(options?: FocusOptions) {
    this.field.focus(options);
  }
}
export function definePlaceElement() {
  if (typeof customElements === "undefined") return;
  if (!customElements.get("gmp-place-autocomplete"))
    customElements.define("gmp-place-autocomplete", PlaceAutocompleteElement);
}

export const places = {
  ...oldPlaces,
  Place,
  AutocompleteSuggestion,
  PlacePrediction,
  PlacePredictionSelectEvent,
  PlaceAutocompleteElement,
  FormattableText,
  StringRange,
  SearchByTextRankPreference: { DISTANCE: "DISTANCE", RELEVANCE: "RELEVANCE" } as const,
  SearchNearbyRankPreference: { DISTANCE: "DISTANCE", POPULARITY: "POPULARITY" } as const,
};
