/**
 * Types shared between the web app and the traffic service. This file is the contract of
 * the traffic API (`/api/traffic/v1/*`). Keep it backwards compatible or bump the version.
 */

export * from "./lez.ts";

export type Position = [lon: number, lat: number];

export interface LineStringGeometry {
  type: "LineString";
  coordinates: Position[];
}

export interface PointGeometry {
  type: "Point";
  coordinates: Position;
}

export type SourceId =
  | "attiki-odos"
  | "vegvesen-flow"
  | "autobahn"
  | "ndw-speed"
  | "ndw-traveltime"
  | "ndw-closures"
  | "ndw-bridges"
  | "cita"
  | "verkeerscentrum"
  | "gipod"
  | "bw-roadworks"
  | "bw-incidents"
  | "berlin"
  | "hamburg"
  | "hamburg-flow"
  | "miv"
  | "cita-flow"
  | "dgt"
  | "bison-fute"
  | "bison-fute-flow"
  | "bordeaux-flow"
  | "rennes-flow"
  | "strasbourg-flow"
  | "charente-maritime"
  | "zagreb"
  | "digitraffic"
  | "digitraffic-tms"
  | "eismoinfo"
  | "eismoinfo-flow"
  | "vegagerdin"
  | "a22"
  | "barcelona-flow"
  | "madrid-flow"
  | "sct"
  | "saxony"
  | "brandenburg"
  | "bologna"
  | "copenhagen"
  | "dortmund"
  | "madrid-works"
  | "paris"
  | "pch"
  | "salzburg"
  | "south-tyrol"
  | "vegvesen"
  | "wales"
  | "zurich"
  | "schleswig-holstein";

export type TrafficEventKind =
  | "closure"
  | "roadworks"
  | "jam"
  | "slow-traffic"
  | "accident"
  | "hazard"
  | "other";

/** A discrete traffic event (closure, roadworks, jam warning, ...). */
export interface TrafficEvent {
  id: string;
  source: SourceId;
  kind: TrafficEventKind;
  title: string;
  description: string[];
  /** Road reference, e.g. "A1" or "N470". */
  road?: string;
  /** Free-text direction, e.g. "Trier -> Saarbrücken". */
  direction?: string;
  startsAt?: string;
  endsAt?: string;
  /** Event is happening right now (as opposed to scheduled in the future). */
  active: boolean;
  /** Event fully blocks the road and is applied as a closure in routing. */
  blocking: boolean;
  /**
   * Closure we don't fully trust (e.g. multi-year municipal records): routing avoids the
   * road with a heavy penalty instead of making it impassable.
   */
  penalized?: boolean;
  /**
   * A closure (or penalty) the traffic service couldn't place on the road network (e.g. the
   * feed's geometry is off the road): routes may still use the road, so `blocking` and
   * `penalized` are off and the app says so.
   */
  notPlaced?: boolean;
  averageSpeedKph?: number;
  delayMinutes?: number;
  maxSpeedKph?: number;
  /**
   * Language-neutral details for feeds that only send codes (NDW DATEX II), translated by the
   * app: the measure (`carriagewayClosures`, `roadClosed`, `laneClosures`), the cause
   * (`roadMaintenance`, …), whether only ramps are affected, and advisory (not mandatory).
   */
  measure?: string;
  cause?: string;
  rampOnly?: boolean;
  advisory?: boolean;
  /**
   * The router closes the road for this report while it is in force (`blocking` says whether
   * it is now). Trips planned ahead avoid only these; display-only reports (a years-old lane
   * layout, advisory measures) are left out.
   */
  routable?: boolean;
  /**
   * The road the traffic service placed the closure on: each directed stretch the router closes
   * (or penalizes), in driving direction, as an encoded polyline (precision 6) of the road
   * network's own shape. `geometry` is the publisher's line, metres off that road and often as
   * near to an open one beside it (a parallel carriageway, the motorway beside a closed ramp).
   * A road closed both ways has a stretch for each, `geometry` runs in only one of them.
   * Only in full answers, and missing where the closure isn't placed.
   */
  closedRoads?: string[];
  /** `closedRoads` is a ferry crossing that isn't running, not a road. */
  ferry?: boolean;
  geometry: LineStringGeometry | PointGeometry;
  updatedAt: string;
}

export type FlowLevel = "free" | "moderate" | "slow" | "jam" | "closed" | "unknown";

/** A measured speed on a stretch of road, already matched to the OSM road network. */
export interface FlowSegment {
  id: string;
  source: SourceId;
  speedKph: number;
  /** Typical speed without congestion (reference value from the source, or speed limit). */
  freeFlowKph?: number;
  level: FlowLevel;
  measuredAt: string;
  /** Valhalla road class of the matched road (motorway, trunk, primary, ...). */
  roadClass?: string;
  geometry: LineStringGeometry;
}

/**
 * A data feed one of our services reads, and how it is doing: a line of `/v1/sources`, in the
 * same shape from the traffic, places and transit services. scripts/monitor/check.sh tells the
 * operator about a feed that is older than its limit (docs/hosting.md#monitoring).
 */
export interface FeedStatus {
  id: string;
  name: string;
  /** ISO code in upper case; "EU" for a feed of several countries. */
  country: string;
  publisher: string;
  license: string;
  attribution: string;
  homepage: string;
  /** What we take from it: "events", "warnings", "fuel" … */
  provides: string[];
  /** How often the source is polled, in seconds. */
  pollIntervalS: number;
  /** Without news for longer than this, the feed counts as dead; a day when not given. */
  maxAgeS?: number;
  /** The same for `dataAt`, where the publisher changes its data less often; else `maxAgeS`. */
  maxDataAgeS?: number;
  /** Not kept over a restart of the service (the feeds with a copy on disk have its time). */
  lastSuccessAt?: string;
  lastAttemptAt?: string;
  lastError?: string;
  /**
   * The newest time in the data itself, where the publisher gives one: a feed that answers
   * with the same old file is dead too.
   */
  dataAt?: string;
  itemCount: number;
  /** How many feeds this line stands for, when it is a group; `itemCount` of them work. */
  feedCount?: number;
}

/** `/v1/sources` of the places and transit services. */
export interface FeedsResponse {
  sources: FeedStatus[];
}

export interface SourceStatus extends FeedStatus {
  id: SourceId;
  provides: Array<"events" | "flow" | "closures">;
  /** Items that could be matched to the road network (and are used for routing). */
  matchedCount: number;
  /**
   * Routing-relevant items (closures, jams) that could not be placed on the road network —
   * e.g. the road is already closed in OSM (access=no) or the feed geometry is off the road.
   */
  unmatchedCount?: number;
  /** Up to 20 ids of unmatched items, for debugging. */
  unmatchedSample?: string[];
}

export interface FeatureCollection<G, P> {
  type: "FeatureCollection";
  features: Array<{ type: "Feature"; id?: string | number; geometry: G; properties: P }>;
}

export type EventsResponse = FeatureCollection<
  LineStringGeometry | PointGeometry,
  Omit<TrafficEvent, "geometry">
>;
/**
 * Clients can keep the road shapes and refresh only the speeds. Join feature ids to
 * `FlowSpeedsResponse` only when both answers have the same opaque `epoch`. Fetch new
 * shapes when it changes, after a restart or when the service recycles expired ids.
 */
export type FlowShapesResponse = FeatureCollection<LineStringGeometry, { source: SourceId }> & {
  epoch: string;
};

/** Levels in the order `FlowSpeed` refers to them by index. */
export const FLOW_LEVELS = ["free", "moderate", "slow", "jam", "closed"] as const;
export type DrawnFlowLevel = (typeof FLOW_LEVELS)[number];

/** `[segment id, speed km/h, free-flow km/h or 0, index into FLOW_LEVELS]` */
export type FlowSpeed = [id: number, speedKph: number, freeFlowKph: number, level: number];

/** The current speeds of the segments in view; segments without a known level are left out. */
export interface FlowSpeedsResponse {
  epoch: string;
  speeds: FlowSpeed[];
  /** Newest measurement per source. */
  measuredAt: Partial<Record<SourceId, string>>;
}

export interface SourcesResponse {
  sources: SourceStatus[];
  liveTraffic: {
    enabled: boolean;
    edgesWithTraffic: number;
    closedEdges: number;
    /** Shortcut edges of the routing graph written along with their regular edges. */
    shortcutsWithTraffic?: number;
    closedShortcuts?: number;
    lastWriteAt?: string;
  };
}

/** One report of `TrafficSummaryResponse.top`: enough for a line in a list. */
export type SummaryEvent = Pick<
  TrafficEvent,
  | "id"
  | "source"
  | "kind"
  | "title"
  | "road"
  | "direction"
  | "measure"
  | "rampOnly"
  | "blocking"
  | "delayMinutes"
> & {
  /** Only the feed's first line (NDW and GIPOD name the road authority there). */
  description: string[];
  /** A point on the report, for flying the map there. */
  point: Position;
};

/**
 * What is going on in a view (`/v1/summary?bbox=`), for the start screen's area card: a few
 * hundred bytes instead of the view's events and speeds.
 */
export interface TrafficSummaryResponse {
  /** Measured road segments in view by level. `segments: 0`: no live speeds, only reports. */
  flow: { segments: number; moderate: number; slow: number; jam: number; closed: number };
  /**
   * Those of them at the centre of the view, per country of the feed that measures them
   * ("nl", "be" …): in the box 10 km around the centre (`?center=`), or in the middle half
   * of a wider view. Speeds from across a border or from the far edge of the view say nothing about the
   * place in the middle: Aachen's roads aren't measured, the Dutch ones next to it are;
   * Hamburg's are, Munich's aren't.
   */
  flowAtCenter: Record<string, TrafficSummaryResponse["flow"]>;
  /** Country at the centre ("is", "nl" …) if all its registered report feeds are down. */
  reportsUnavailableFor?: string;
  /** Active reports in view: jams and slow traffic, accidents, closed roads, roadworks. */
  jams: number;
  accidents: number;
  closures: number;
  roadworks: number;
  /** Up to 10 active jams (longest delay first), then accidents, then closures. */
  top: SummaryEvent[];
}

/** Classifies a measured speed relative to free flow. */
export function flowLevel(speedKph: number, freeFlowKph?: number): FlowLevel {
  if (!Number.isFinite(speedKph)) return "unknown";
  if (speedKph <= 0) return "closed";
  if (!freeFlowKph || freeFlowKph <= 0) {
    if (speedKph < 15) return "jam";
    if (speedKph < 35) return "slow";
    return "unknown";
  }
  const ratio = speedKph / freeFlowKph;
  if (ratio >= 0.8) return "free";
  if (ratio >= 0.55) return "moderate";
  if (ratio >= 0.3) return "slow";
  return "jam";
}

export type BBox = [west: number, south: number, east: number, north: number];

export function parseBBox(value: string | null | undefined): BBox | undefined {
  if (!value) return undefined;
  const parts = value.split(",").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return undefined;
  const [w, s, e, n] = parts as BBox;
  if (w >= e || s >= n) return undefined;
  return [w, s, e, n];
}

export function bboxOfCoordinates(coords: Position[]): BBox {
  let w = Number.POSITIVE_INFINITY;
  let s = Number.POSITIVE_INFINITY;
  let e = Number.NEGATIVE_INFINITY;
  let n = Number.NEGATIVE_INFINITY;
  for (const [x, y] of coords) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
}

export function bboxIntersects(a: BBox, b: BBox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

// --- places service (/api/places/v1/*) ---------------------------------------------------

/** A photo of a place, served through our own image proxy (no third-party requests). */
export interface PlacePhoto {
  /** Image URL on our own origin (signed proxy URL). */
  url: string;
  /** A smaller version (500 px wide) of the same image, where the source offers one. */
  smallUrl?: string;
  /** A thumbnail (120 px wide) for a row of a list, where the source offers one. */
  thumbUrl?: string;
  width?: number;
  height?: number;
  /** "photo" = picture of the place (Commons), "street" = street-level view (Panoramax). */
  kind: "photo" | "street";
  /** Plain-text author / uploader for the attribution line. */
  author?: string;
  /** Short licence name, e.g. "CC BY-SA 4.0". */
  license?: string;
  licenseUrl?: string;
  /** Page of the photo at its source (for attribution and "more"). */
  sourceUrl: string;
  source: "Wikimedia Commons" | "Panoramax";
  takenAt?: string;
  /** How it was found. The card labels a "nearby" one ("Taken nearby"): its title only names the place. */
  via?: PhotoVia;
}

/**
 * How a photo was linked to the place: "osm" = the OSM object's own `image`,
 * `wikimedia_commons` or `panoramax` tag; "wikidata" = the item's images (P18, P5775, P3451); "article" =
 * the Wikipedia article's lead image; "category" = a file of the tagged Commons category;
 * "depicts" = a Commons file that depicts the item (P180), taken nearby; "nearby" = a
 * Commons file taken within 100 m whose title names the place; "street" = a street-level
 * picture that looks at it.
 */
export type PhotoVia =
  | "osm"
  | "wikidata"
  | "article"
  | "category"
  | "depicts"
  | "nearby"
  | "street";

export interface PlaceDescription {
  text: string;
  source: "Wikipedia" | "Wikidata" | "Wikivoyage";
  url: string;
  license: string;
  /**
   * BCP 47 tag of the text's language. Not always the UI language: a place without an
   * article in it gets one in English or the local language, which the card names.
   */
  lang?: string;
}

/**
 * Address and phone of the place's Wikidata item (CC0). The card uses them where OSM has none:
 * a museum mapped as an area without `addr:*` gets the nearest street from the geocoder, often
 * the wrong one (the Rijksmuseum: "Paulus Potterstraat" instead of "Museumstraat 1").
 */
export interface PlaceContact {
  /** The street address as Wikidata writes it (P6375): "Museumstraat 1", "Hachmannplatz 16, 20099 Hamburg". */
  address?: string;
  /** P281 */
  postcode?: string;
  /** P1329, as written there: "+31-20-674-7352" */
  phone?: string;
  source: "Wikidata";
  /** The item, to check or correct the values: https://www.wikidata.org/wiki/Q190804 */
  url: string;
}

export interface PlaceMediaResponse {
  photos: PlacePhoto[];
  description?: PlaceDescription;
  /** One line about the place ("Art museum in Amsterdam"): its Wikidata description (CC0). */
  summary?: string;
  /** Travel guide snippet (Wikivoyage) for towns and sights that have an article. */
  travel?: PlaceDescription;
  /** A source didn't answer (timeout, 5xx): what's missing may come later; kept minutes, not a day. */
  incomplete?: boolean;
  /** A search for more photos was left out (Commons busy): kept an hour, not a day. */
  skipped?: boolean;
  /** Address and phone from Wikidata, when its item has them. */
  contact?: PlaceContact;
}

// --- Reviews (apps/places /v1/reviews) -----------------------------------------------------

export interface PlaceReview {
  license: string;
  /** The review's signature, that of its first version: what an edit or a deletion names. */
  id?: string;
  /** The key that signed it (PEM on one line): the device that has this key wrote it. */
  kid?: string;
  /** Photos the reviewer added, through the image proxy, under the review's licence. */
  photos?: Array<{ url: string; label?: string }>;
  /** The review on Mangrove. */
  url?: string;
  /** The service shortened or reformatted the review. */
  modified?: boolean;
  /** 0–100 */
  rating?: number;
  opinion?: string;
  nickname?: string;
  date?: string;
}

/**
 * GET /v1/reviews/original/:id: the latest version of a review as its author signed it. An edit
 * replaces all of it, so the author's device starts from this and leaves the rest as it is.
 */
export interface ReviewOriginal {
  /** When this version was signed (Unix seconds). */
  iat: number;
  /** 0–100 */
  rating?: number;
  opinion?: string;
  images?: Array<{ src: string; label?: string }>;
  metadata: Record<string, string | number | boolean>;
}

export interface ReviewsResponse {
  reviews: PlaceReview[];
  count: number;
  /** 0–100 */
  average?: number;
  source: "Mangrove Reviews";
  /** Distinct licences of the returned reviews for clients with a single credit line. */
  license: string;
}

/** POST /v1/reviews/summary: how many reviews a place in a list has, and their average. */
export interface ReviewSummary {
  count: number;
  /** 0–100 */
  average?: number;
}

export interface ReviewSummariesResponse {
  /** In the order of the request; null for a place without reviews. */
  summaries: Array<ReviewSummary | null>;
}

// --- Street-level pictures (apps/places /v1/street) ------------------------------------

export interface StreetPictureRef {
  collection: string;
  id: string;
}

/** Another picture to walk to: where it is, so the viewer can point an arrow at it. */
export interface StreetLink extends StreetPictureRef {
  lngLat: [number, number];
  takenAt?: string;
}

export interface StreetPicture extends StreetPictureRef {
  lngLat: [number, number];
  /** Through our image proxy. */
  url: string;
  /** 360° picture (equirectangular). */
  panorama: boolean;
  takenAt?: string;
  /** Camera heading in degrees. */
  azimuth?: number;
  author?: string;
  license?: string;
  /** Who publishes it, for the credit line; Commons pictures have no neighbours or heading. */
  source: "Panoramax" | "Wikimedia Commons";
  sourceUrl: string;
  /** Neighbours in the same photo sequence. */
  prev?: StreetLink;
  next?: StreetLink;
  /**
   * Pictures of other sequences close by: side streets to walk into, and the same spot on
   * other dates.
   */
  related?: StreetLink[];
  /**
   * The full resolution as `cols` × `rows` tiles (360° pictures), each at
   * `/v1/street/<collection>/<id>/tiles/<col>/<row>`: the viewer loads the ones in view.
   */
  tiles?: { cols: number; rows: number };
}

export interface StreetPictureResponse {
  picture: StreetPicture | null;
}

/** Licensed photos around the rounded map centre, including isolated panoramas. */
export interface StreetViewpointsResponse {
  pictures: StreetPicture[];
}

// --- Speed limits to check (data/tiles/speed-signs.json, written by apps/signs) --------------

/** A road whose limit on the map differs from the sign beside it. */
export interface SignCheck {
  /** Of the sign and the road it is asked about (`signId`). */
  id: string;
  /** OSM way. */
  way: number;
  name?: string;
  /** km/h on the map; null = none entered. */
  map: number | "unlimited" | null;
  /** km/h on the sign. */
  sign: number;
  zone?: true;
  lngLat: [number, number];
  /** Where the traffic it speaks to drives, in degrees clockwise from north. */
  heading: number;
  /** The road the question is about, from the sign on: a polyline of precision 5. */
  road: string;
  /** The day it was last seen or, from a register, put up. */
  last: string;
  /** The day somebody last edited the road in OSM, if that was after `last`. */
  edited?: string;
  /** How many photos show it; from a register: undefined. */
  photos?: number;
  /** The photo to look at, and the sign in it in pixels of the full photo (left, top, right, bottom). */
  photo?: StreetPictureRef & {
    box: [number, number, number, number];
    size: [number, number];
    taken: string;
  };
  /** Two people looked at it and nobody disagreed: the sign is right. */
  confirmed?: true;
  /** Two people turned it down: not shown. It stays in the list so that their answers stay with it. */
  refused?: true;
}

export interface SignChecks {
  /** The day the list was made. */
  made: string;
  /** What the list may be used under, and who has to be named with it. */
  license: string;
  sources: string[];
  photographers: string[];
  signs: SignCheck[];
}

/** What a person said about a sign. "right": its limit holds there, for every car at all times. */
export type SignAnswer = "right" | "wrong" | "unclear";

/** What hangs below a sign. "limits": the hours or vehicles it is for, so it isn't for every car. */
export type SignBelow = "nothing" | "limits" | "other";

/** An answer, with what it was about: a later list may have another sign on that road (`sameSign`). */
export interface SignAnswered
  extends Pick<SignCheck, "id" | "way" | "name" | "sign" | "lngLat" | "heading"> {
  answer: SignAnswer;
  /** What the person went by: the sign in its photo, or because they know the place. */
  by: "photo" | "place";
  /** What the person saw below the sign, if they said. */
  below?: SignBelow;
  on: string;
}

/** One person's answers, as the web app keeps them. */
export interface SignAnswers {
  /** A random id: two files of one person are not two opinions. */
  person: string;
  answers: SignAnswered[];
}

/** All of a person's answers at one time. A newer file replaces an older one: some may be taken back. */
export interface SignAnswersFile extends SignAnswers {
  /** ISO time. */
  saved: string;
}

// --- EV charging (apps/places /v1/charging) ---------------------------------------------

/** Plug standard, simplified for display. */
export type PlugType = "type2" | "ccs" | "chademo" | "type1" | "other";

export interface ChargeConnectors {
  plug: PlugType;
  /** kW */
  powerKw: number;
  dc: boolean;
  total: number;
  /** Live: connectors free right now (undefined = no live data). */
  available?: number;
  /** Price for charging without a contract ("ad hoc", AFIR), if the operator publishes it. */
  price?: ChargePrice;
}

/**
 * An ad-hoc price, VAT included. Only the parts that always apply: blocking fees after a
 * while or time-of-day prices are left out. `kWhMax`: the highest of several energy prices
 * (Tesla publishes one per time of day without saying when).
 */
export interface ChargePrice {
  /** ISO 4217, e.g. EUR. */
  currency: string;
  kWh?: number;
  kWhMax?: number;
  minute?: number;
  session?: number;
}

export interface ChargeLocation {
  id: string;
  lngLat: Position;
  name?: string;
  operator?: string;
  address?: string;
  connectors: ChargeConnectors[];
  /** When the operator last reported (ISO). */
  updated?: string;
  /**
   * ndw, chargy: live availability; ocpdb: German operators' live AFIR feeds via MobiData BW;
   * bnetza: the German register (locations, no live state); bfe: Switzerland's charging
   * points with their live state (Swiss Federal Office of Energy); ecomovement: Belgium's
   * charge points from Eco-Movement's AFIR API (no live state); irve, fintraffic, vialietuva,
   * tii, yme: the access points of France, Finland, Lithuania, Ireland and Greece (live state).
   * hamburg and belib: city states on national sites. letel, greenmobility and evolt:
   * regional or operator feeds. chargyuk and indigo: UK and Belgian inventory only.
   */
  source:
    | "ndw"
    | "chargy"
    | "ocpdb"
    | "bnetza"
    | "bfe"
    | "ecomovement"
    | "irve"
    | "fintraffic"
    | "vialietuva"
    | "tii"
    | "yme"
    | "hamburg"
    | "belib"
    | "letel"
    | "greenmobility"
    | "evolt"
    | "chargyuk"
    | "indigo";
  /** Who published it, with the licence ("EnBW AG (CC BY 4.0)"). */
  publisher?: string;
}

export interface ChargingResponse {
  locations: ChargeLocation[];
  /** Per source: when we last fetched it successfully (ISO). */
  fetched: Partial<Record<ChargeLocation["source"], string>>;
}

// --- Parking occupancy (apps/places /v1/parking) ------------------------------------------

export interface ParkingSite {
  id: string;
  name: string;
  lngLat: Position;
  /** At a restricted P+R the count covers ordinary spaces for this network's riders only. */
  standardSpacesFor?: string;
  /** Licence of the adapted database when distributed under ODbL. */
  licenseUrl?: string;
  /** Spaces in total and free right now (free undefined = no live count). */
  capacity?: number;
  free?: number;
  /** Closed now, or reported full. */
  open?: boolean;
  full?: boolean;
  /** When the operator last counted (ISO). */
  updated?: string;
  /** The operator's page. */
  url?: string;
  source: "mobidata-bw" | "rdw" | "gent" | "vdl" | "city";
  /** Who published it, where the licence asks to name them ("Stadt Freiburg"). */
  publisher?: string;
}

export interface ParkingResponse {
  sites: ParkingSite[];
}

/**
 * How full a car park usually is (`/v1/parking/typical?id=`), learnt by the places service
 * from the operator's own live counts: no visitor data. Hours in the region's local time
 * (`@openwebmap/shared/week`).
 */
export type ParkingTypical = WeeklyOccupancy;

export interface WeeklyOccupancy {
  id: string;
  /**
   * Mean per weekday (0 = Monday) and hour, null where too few days were counted.
   * Car parks use percent taken, other venues their sensors' counts.
   */
  week: Array<Array<number | null>>;
  /** The first day counted ("2026-11-22"): how much there is behind the chart. */
  since: string;
}

// --- Busyness of other places (apps/places /v1/occupancy) ---------------------------------

/** Every venue with open live counts, by OSM object ("w10696509": n, w or r, then the id). */
export interface OccupancyResponse {
  venues: Record<string, VenueOccupancy>;
}

/** What a card needs to show a venue, whoever counts there: the apps know no publisher. */
export interface VenueOccupancy {
  /** Whom to credit, with the licence ("Stadt … (CC BY 4.0)"). */
  source: string;
  /** The venue's IANA time zone: the hours of `typical` are its local ones. */
  timeZone: string;
  live?: {
    /** When it was counted, and from when on the reading is too old to show (ISO). */
    updated: string;
    until: string;
    /** The sensors' count. It can include someone twice and has no maximum. */
    count: number;
    /** The publisher's own scale, e.g. 2 of 4. */
    level?: { value: number; of: number };
  };
  typical?: WeeklyOccupancy;
}

// --- Fuel prices (apps/places /v1/fuel) ---------------------------------------------------

/**
 * petrol: standard petrol without an ethanol rating, e5: E5, e10: Super 95 E10, super98: Super Plus 98, diesel: road diesel (B7),
 * lpg: autogas, e85: ethanol (France). Germany's market transparency unit (MTS-K) reports
 * e5, e10 and diesel.
 */
export type FuelKind = "petrol" | "e5" | "e10" | "super98" | "diesel" | "lpg" | "e85";

/** Prices per litre including VAT, in the station's currency (caps are in euros). */
export type FuelPrices = Partial<Record<FuelKind, number>>;

/** One station's own prices. */
export interface FuelStation {
  /** "mtsk:<the station's MTS-K UUID>", "fuel:<feed>:<the publisher's number>". */
  id: string;
  /** Empty where the feed names no stations (France). */
  name: string;
  brand?: string;
  /** "Mehringdamm 12, 10961 Berlin": the station's master data, shown with its prices. */
  address?: string;
  lngLat: Position;
  prices: FuelPrices;
  /** ISO 4217, major units. Absent on older euro feeds. Only sent with currencies=1. */
  currency?: "GBP" | "RON" | "ISK" | "EUR";
  /** ISO code in lower case; missing for MTS-K's, all of them German. */
  country?: string;
  /**
   * Newest price or snapshot time (ISO). The open feeds' times are the station's own
   * clock with its offset: "2026-12-18T10:08+01:00". Spain's is the file's, in Madrid's time.
   */
  updated?: string;
  /** The prices reported earlier than `updated`, each with its time. */
  times?: Partial<Record<FuelKind, string>>;
  /** Fuels only sold with service, at this price (Italy); the others are self-service. */
  served?: FuelKind[];
  /**
   * mtsk: live data; example: the development fixture, never real prices; the others are in
   * the answer's `sources`.
   */
  source: string;
}

/**
 * Who publishes a country's station prices, as the apps show it. It comes with the answer, so
 * a further country needs no update of the apps.
 */
export interface FuelSource {
  /** The publisher, with the licence's name if there is one. */
  name: string;
  url: string;
  /** Times refer to the published snapshot, not individual price changes. */
  snapshot?: boolean;
  /** Full notice where the licence requires it in redistributed copies. */
  notice?: string;
  /** What the pumps there call the fuels ("Gazole"); FUEL_LABELS where one is missing. */
  names?: Partial<Record<FuelKind, string>>;
  /** What they call a price with service ("servito"). */
  served?: string;
}

/** A country's official maximum pump prices (BE, LU): stations may sell for less, not more. */
export interface FuelMaxPrices {
  country: "be" | "lu";
  prices: FuelPrices;
  /** The day the newest of these prices applies from (YYYY-MM-DD, local time). */
  validFrom: string;
  /** statbel: FPS Economy's official rates via Statbel (CC BY 4.0); statec: STATEC (CC0). */
  source: "statbel" | "statec";
}

export interface FuelResponse {
  stations: FuelStation[];
  /**
   * The publishers of `stations`, by `source`. Those are only sent to a client that says it
   * credits them from here (`&credits=1`): older apps would name MTS-K.
   */
  sources?: Record<string, FuelSource>;
  /** Every country's maximum prices we know (two small entries): the client picks by place. */
  max: FuelMaxPrices[];
}

/**
 * What a "wrong data" report says, in MTS-K's own terms (ComplaintTypeEnum of its complaint
 * model 01-01-00): a wrong price comes with the price seen, the others with the right value.
 */
export type FuelComplaintType =
  | "wrongPriceE5"
  | "wrongPriceE10"
  | "wrongPriceDiesel"
  | "wrongPetrolStationName"
  | "wrongPetrolStationBrand"
  | "wrongPetrolStationStreet"
  | "wrongPetrolStationHouseNumber"
  | "wrongPetrolStationPostcode"
  | "wrongPetrolStationPlace";

/** POST /v1/fuel/complaints. Nothing about the sender is kept. */
export interface FuelComplaint {
  /** The station's id as /v1/fuel gives it ("mtsk:<uuid>"). */
  station: string;
  type: FuelComplaintType;
  /** wrongPrice*: the price at the pump (€/l). */
  price?: number;
  /** The others: the right name, brand, street, house number, postcode or place. */
  text?: string;
}

// --- Weather warnings (apps/places /v1/warnings) ------------------------------------------

export type WarningSeverity = "moderate" | "severe" | "extreme";

export interface WeatherWarning {
  id: string;
  /**
   * DWD EC_GROUP, e.g. WIND, RAIN, FROST, SNOWFALL, THUNDERSTORM, FOG, HEAT …; MeteoAlarm also
   * SNOW_ICE, FLOOD, COASTAL, MARINE, AVALANCHE, FIRE, DROUGHT.
   */
  group: string;
  severity: WarningSeverity;
  /** Official headline (German for DWD); "" when the publisher sends no text. */
  headline: string;
  description?: string;
  instruction?: string;
  onset?: string;
  expires?: string;
  source:
    | "dwd"
    | "knmi"
    | "geosphere"
    | "meteolux"
    | "meteoalarm"
    | "dhmz"
    | "aemet"
    | "fmi"
    | "anm";
  /**
   * MeteoAlarm: the national service that issued it, and when. Its terms ask to show both with
   * every warning, with a link to meteoalarm.org and its disclaimer (docs/data-sources/weather.md).
   */
  issuer?: string;
  issued?: string;
  /**
   * MeteoAlarm: the area in the service's own words, where the warning names it by a code and its
   * outline is an administrative boundary from OSM. The apps show both facts with the warning.
   * "" when the service gives no name.
   */
  osmArea?: string;
  /** Some of its areas have no outline: the warning also holds where the map doesn't draw it. */
  areasMissing?: true;
  /**
   * Texts in the language they're in ("de" for DWD; "nl" and "en" for KNMI; "fr" for MeteoLux,
   * with German and English as translations). GeoSphere's have none: headline "". MeteoAlarm's
   * in the country's language, nearly always with English as a translation.
   */
  lang?: string;
  /** The same texts in other languages, where the publisher provides them. */
  translations?: Partial<
    Record<string, { headline: string; description?: string; instruction?: string }>
  >;
}

// --- Air quality (apps/places /v1/air) ----------------------------------------------------

export interface AirComponent {
  code: string;
  value: number;
  unit: string;
}

export interface AirQuality {
  /** Near-real-time air quality data, subject to revision. */
  provisional?: true;
  /** 0 very good, 1 good, 2 moderate, 3 poor, 4 very poor (UBA air quality index). */
  index: number;
  measuredAt: string;
  station: string;
  distanceM: number;
  components: AirComponent[];
  source: string;
  license: string;
}

export interface AirQualityResponse {
  air?: AirQuality;
}

/** One measuring station with a recent reading (the map layer, /v1/air/stations). */
export interface AirStation {
  /** Near-real-time air quality data, subject to revision. */
  provisional?: true;
  /** Unique across sources, e.g. "uba:2201", "ircel:1234". */
  id: string;
  name: string;
  lon: number;
  lat: number;
  /** Same scale as {@link AirQuality.index}. */
  index: number;
  measuredAt: string;
  components: AirComponent[];
  source: string;
  license: string;
}

/** Indicative outdoor PM2.5 at a point only. Never an index or a nearest-station candidate. */
export interface AirSensor extends Omit<AirStation, "index"> {
  monitorId: number;
  contributor?: string;
  source: "AirGradient";
  license: "CC BY-SA 4.0";
}

export interface AirStationsResponse {
  /** Only for maps that distinguish and credit community sensors (sensors=1). */
  sensors?: AirSensor[];
  /** OpenWebMap's rights in the combined database only. Each station keeps its own licence. */
  databaseLicense?: "CC BY-SA 4.0";
  /** Stations whose latest reading is at most four hours old (measured values, not a model). */
  stations: AirStation[];
}

// --- Rain radar (apps/places /v1/radar) ---------------------------------------------------

export interface RadarFrame {
  /** "202611241500": used in tile URLs. */
  id: string;
  time: string;
  /** Nowcast rather than measured. */
  forecast: boolean;
}

export interface RadarFramesResponse {
  frames: RadarFrame[];
  /** The latest measured frame. */
  now: string;
  minZoom: number;
  maxZoom: number;
  /** The area of a frame's image: DWD's composite, and the only one with a forecast. */
  bounds: [number, number, number, number];
  /**
   * The rest of Europe's radars (EUMETNET OPERA) in a second, coarser image that leaves `bounds`
   * out: `/v1/radar/<id>/around`, for forecast frames `/v1/radar/forecast/around` ("no data").
   */
  around?: { bounds: [number, number, number, number] };
}

// --- Wind and temperature on the map (apps/places /v1/weather-map) -------------------------

/** What can be drawn; `direction` is what the wind's arrows need, no picture. */
export type WeatherMapField = "temperature" | "wind" | "direction";

/**
 * The hours of the newest run of DWD's model ICON-EU that are ahead. An hour's values are
 * `/v1/weather-map/<id>/<field>`: PNGs with a palette, over `bounds` in Web Mercator, whose
 * pixels' palette index is the value itself (0: no data). So the colours and the numbers on the
 * map are the same file (web weather/forecastMap.ts, Android core/model/ForecastMap.kt):
 *
 * - `temperature`: °C + 100, two metres above the ground
 * - `wind`: m/s + 1, the mean at ten metres
 * - `direction`: where the wind comes from, tens of degrees (0–35) + 1. A quarter as wide and
 *   high: one pixel for 4 × 4 of the others.
 */
export interface WeatherMapResponse {
  /** When the model started (ISO): how old the forecast is. */
  run: string;
  hours: Array<{ id: string; time: string }>;
  bounds: [number, number, number, number];
  /** The pictures' colours at some values (°C, m/s), blended between them. */
  colors: Record<"temperature" | "wind", Array<[value: number, color: string]>>;
}

/** One result per requested point, in order. Only `covered` confirms a current, complete feed. */
export type WarningCoverage = "covered" | WarningGap["why"];

export interface WarningsResponse {
  /** Absent on older servers. An empty warning list alone says nothing about coverage. */
  coverage?: WarningCoverage[];
  warnings: WeatherWarning[];
  /** Last DWD fetch only. */
  fetched?: string;
}

/** Polygons, each an outer ring and its holes, as polylines of `WARNINGS_MAP_PRECISION`. */
export type WarningShape = string[][];

/** Decimal places of the areas in `WarningsMapResponse` (about 100 m). */
export const WARNINGS_MAP_PRECISION = 3;

/** A warning for the map: without its texts, which `/v1/warnings/areas?id=` has. */
export interface MapWarning
  extends Pick<
    WeatherWarning,
    "id" | "group" | "severity" | "source" | "onset" | "expires" | "issuer" | "issued"
  > {
  /** Its simplified area: an index into `shapes`. */
  shape: number;
}

/**
 * A country whose warnings the map can't show, or not all of them: an empty map there doesn't
 * mean that there is no warning.
 */
export interface WarningGap {
  /** ISO code in lower case. */
  country: string;
  /**
   * `none`: no service we read. `areas`: it has warnings now whose area we don't have (or may
   * not pass on). `old`: its service hasn't answered lately. `coast`: the only warnings without
   * an area are for the sea or the coast, so on land the map is complete. Only for clients that
   * ask for it (`&coast=1`), others get `areas`.
   */
  why: "none" | "areas" | "old" | "coast";
  shape: WarningShape;
}

/** `/v1/warnings/map`: all warnings in force or ahead, with simplified areas. */
export interface WarningsMapResponse {
  warnings: MapWarning[];
  shapes: WarningShape[];
  gaps: WarningGap[];
  /** When each publisher last answered; MeteoAlarm: the oldest of the countries that count. */
  checked: Partial<Record<WeatherWarning["source"], string>>;
}

/** `/v1/warnings/areas?id=…`: warnings with their texts, and their areas as published. */
export interface WarningAreasResponse {
  warnings: WeatherWarning[];
  /** GeoJSON `MultiPolygon` coordinates of the warnings' areas, one that several share once. */
  areas: Position[][][][];
}

// --- weather forecast (/api/places/v1/forecast) ------------------------------------------

/** What the sky does in an hour or a day, for an icon and a word (from DWD's `ww` codes, MET Norway's symbols). */
export type ForecastSky =
  | "clear"
  | "partly"
  | "cloudy"
  | "fog"
  | "drizzle"
  | "rain"
  | "sleet"
  | "snow"
  | "showers"
  | "thunder";

export interface ForecastHour {
  /**
   * ISO time of the values: the temperature and the wind at that time; precipitation and the
   * sky are of the hour before it (as MOSMIX's `RR1c`, `ww`).
   */
  time: string;
  tempC: number;
  /** Precipitation in this hour (mm). */
  precipMm?: number;
  sky: ForecastSky;
  windKph?: number;
}

export interface ForecastDay {
  /** Date on the clock of the place asked about, YYYY-MM-DD. */
  date: string;
  minC: number;
  maxC: number;
  precipMm: number;
  sky: ForecastSky;
}

/**
 * The point forecast of the nearest DWD station (MOSMIX), or MET Norway's for the place where no
 * station is near. MET Norway's goes only to clients that name it (`&sources=dwd,metno`).
 */
export type ForecastResponse = ForecastValues &
  ({ source: "dwd"; station: { name: string; distanceKm: number } } | { source: "metno" });

export interface ForecastValues {
  /** When the publisher issued the forecast (ISO). */
  issued: string;
  /** The next 24 hours. */
  hours: ForecastHour[];
  /** Today and the next days (up to 7). */
  days: ForecastDay[];
}

// --- aerial imagery (/api/places/v1/imagery/*) ------------------------------------------

/** One aerial imagery provider, as listed by `/v1/imagery/sources`. */
export interface ImagerySourceInfo {
  id: string;
  /** Publisher, e.g. "Beeldmateriaal Nederland / PDOK". */
  name: string;
  /** Plain-text attribution line the map must show while this source is in view. */
  attribution: string;
  license: string;
  licenseUrl?: string;
  /** Page of the dataset at the publisher. */
  url: string;
}

export interface ImagerySourcesResponse {
  /** Sources whose imagery is in the requested view (all sources without `bbox`). */
  sources: ImagerySourceInfo[];
  /** The map zoom the imagery begins at (further out the vector basemap shows). */
  minZoom: number;
  maxZoom: number;
}

/** One municipal register entry, separate from a nearby place's OSM tags. */
export interface Facility {
  id: string;
  kind: "toilets" | "drinking_water";
  lngLat: Position;
  /** Location and conditions in the publisher's language, never HTML or opening_hours. */
  location: string;
  access: string;
  credit: string;
  /** Suppress a second pin within this many metres. Default 45. */
  duplicateM?: number;
  /** Date of the register, not a live check or a promise of access. */
  report?: { date: string; working: boolean };
}
