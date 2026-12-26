/** The enums of the API: names and values as documented (and typed in @types/google.maps, which `../test/conformance.test.ts` compares them with). */

const same = <const T extends string[]>(...names: T) =>
  Object.fromEntries(names.map((n) => [n, n])) as { [K in T[number]]: K };

export const ControlPosition = {
  TOP_LEFT: 1,
  TOP_CENTER: 2,
  TOP: 2,
  TOP_RIGHT: 3,
  LEFT_CENTER: 4,
  LEFT: 5,
  LEFT_TOP: 5,
  LEFT_BOTTOM: 6,
  RIGHT: 7,
  RIGHT_TOP: 7,
  RIGHT_CENTER: 8,
  RIGHT_BOTTOM: 9,
  BOTTOM_LEFT: 10,
  BOTTOM_CENTER: 11,
  BOTTOM: 11,
  BOTTOM_RIGHT: 12,
  CENTER: 13,
  BLOCK_START_INLINE_START: 14,
  BLOCK_START_INLINE_CENTER: 15,
  BLOCK_START_INLINE_END: 16,
  INLINE_START_BLOCK_CENTER: 17,
  INLINE_START_BLOCK_START: 18,
  INLINE_START_BLOCK_END: 19,
  INLINE_END_BLOCK_START: 20,
  INLINE_END_BLOCK_CENTER: 21,
  INLINE_END_BLOCK_END: 22,
  BLOCK_END_INLINE_START: 23,
  BLOCK_END_INLINE_CENTER: 24,
  BLOCK_END_INLINE_END: 25,
} as const;

export const MapTypeId = {
  ROADMAP: "roadmap",
  SATELLITE: "satellite",
  HYBRID: "hybrid",
  TERRAIN: "terrain",
} as const;

export const MapTypeControlStyle = {
  DEFAULT: 0,
  HORIZONTAL_BAR: 1,
  DROPDOWN_MENU: 2,
  INSET: 3,
  INSET_LARGE: 4,
} as const;
export const ZoomControlStyle = { DEFAULT: 0, SMALL: 1, LARGE: 2, ANDROID: 3 } as const;
export const NavigationControlStyle = { DEFAULT: 0, SMALL: 1, ANDROID: 2, ZOOM_PAN: 3 } as const;
export const ScaleControlStyle = { DEFAULT: 0 } as const;

export const Animation = { BOUNCE: 1, DROP: 2 } as const;
export const SymbolPath = {
  CIRCLE: 0,
  FORWARD_CLOSED_ARROW: 1,
  FORWARD_OPEN_ARROW: 2,
  BACKWARD_CLOSED_ARROW: 3,
  BACKWARD_OPEN_ARROW: 4,
} as const;
export const StrokePosition = { CENTER: 0, INSIDE: 1, OUTSIDE: 2 } as const;
export const CollisionBehavior = same(
  "OPTIONAL_AND_HIDES_LOWER_PRIORITY",
  "REQUIRED",
  "REQUIRED_AND_HIDES_OPTIONAL",
);
export const ColorScheme = same("DARK", "FOLLOW_SYSTEM", "LIGHT");
export const RenderingType = same("RASTER", "UNINITIALIZED", "VECTOR");

export const GeocoderStatus = same(
  "ERROR",
  "INVALID_REQUEST",
  "OK",
  "OVER_QUERY_LIMIT",
  "REQUEST_DENIED",
  "UNKNOWN_ERROR",
  "ZERO_RESULTS",
);
export const GeocoderLocationType = same(
  "APPROXIMATE",
  "GEOMETRIC_CENTER",
  "RANGE_INTERPOLATED",
  "ROOFTOP",
);
export const DirectionsStatus = same(
  "INVALID_REQUEST",
  "MAX_WAYPOINTS_EXCEEDED",
  "NOT_FOUND",
  "OK",
  "OVER_QUERY_LIMIT",
  "REQUEST_DENIED",
  "UNKNOWN_ERROR",
  "ZERO_RESULTS",
);
export const DistanceMatrixStatus = same(
  "INVALID_REQUEST",
  "MAX_DIMENSIONS_EXCEEDED",
  "MAX_ELEMENTS_EXCEEDED",
  "OK",
  "OVER_QUERY_LIMIT",
  "REQUEST_DENIED",
  "UNKNOWN_ERROR",
);
export const DistanceMatrixElementStatus = same("NOT_FOUND", "OK", "ZERO_RESULTS");
export const ElevationStatus = same(
  "DATA_NOT_AVAILABLE",
  "INVALID_REQUEST",
  "OK",
  "OVER_QUERY_LIMIT",
  "REQUEST_DENIED",
  "UNKNOWN_ERROR",
);
export const MaxZoomStatus = same("ERROR", "OK");
export const TravelMode = same("BICYCLING", "DRIVING", "TRANSIT", "TWO_WHEELER", "WALKING");
export const UnitSystem = { METRIC: 0, IMPERIAL: 1 } as const;
export const TrafficModel = {
  BEST_GUESS: "bestguess",
  OPTIMISTIC: "optimistic",
  PESSIMISTIC: "pessimistic",
} as const;
export const TransitMode = same("BUS", "LIGHT_RAIL", "RAIL", "SUBWAY", "TRAIN", "TRAM");
export const TransitRoutePreference = same("FEWER_TRANSFERS", "LESS_WALKING");
export const VehicleType = same(
  "BUS",
  "CABLE_CAR",
  "COMMUTER_TRAIN",
  "FERRY",
  "FUNICULAR",
  "GONDOLA_LIFT",
  "HEAVY_RAIL",
  "HIGH_SPEED_TRAIN",
  "INTERCITY_BUS",
  "METRO_RAIL",
  "MONORAIL",
  "OTHER",
  "RAIL",
  "SHARE_TAXI",
  "SUBWAY",
  "TRAM",
  "TROLLEYBUS",
);
export const StreetViewStatus = same("OK", "UNKNOWN_ERROR", "ZERO_RESULTS");
export const StreetViewPreference = { BEST: "best", NEAREST: "nearest" } as const;
export const StreetViewSource = {
  DEFAULT: "default",
  GOOGLE: "google",
  OUTDOOR: "outdoor",
} as const;
export const KmlLayerStatus = same(
  "DOCUMENT_NOT_FOUND",
  "DOCUMENT_TOO_LARGE",
  "FETCH_ERROR",
  "INVALID_DOCUMENT",
  "INVALID_REQUEST",
  "LIMITS_EXCEEDED",
  "OK",
  "TIMED_OUT",
  "UNKNOWN",
);
