import { tell } from "./base/env.ts";
import { event } from "./base/event.ts";
import { LatLng, LatLngBounds, Point, Size } from "./base/latlng.ts";
import { MVCArray, MVCObject } from "./base/mvc.ts";
import * as constants from "./constants.ts";
import { encoding, poly } from "./geometry/poly.ts";
import { spherical } from "./geometry/spherical.ts";
import { defineMapElement, MapElement } from "./map/element.ts";
import { GoogleMap, MapTypeRegistry } from "./map/map.ts";
import { Settings } from "./map/settings.ts";
import { ImageMapType, StyledMapType } from "./map/tiles.ts";
import { AdvancedMarkerElement, defineElements, PinElement } from "./overlays/advancedMarker.ts";
import { Data } from "./overlays/data.ts";
import { InfoWindow } from "./overlays/infoWindow.ts";
import {
  BicyclingLayer,
  DrawingManager,
  GroundOverlay,
  HeatmapLayer,
  KmlLayer,
  OverlayType,
  TrafficLayer,
  TransitLayer,
} from "./overlays/layers.ts";
import { Marker, MarkerImage } from "./overlays/marker.ts";
import { OverlayView } from "./overlays/overlayView.ts";
import { Circle, Polygon, Polyline, Rectangle } from "./overlays/shapes.ts";
import {
  DirectionsRenderer,
  DirectionsService,
  DistanceMatrixService,
} from "./services/directions.ts";
import { Geocoder } from "./services/geocoder.ts";
import { definePlaceElement, places } from "./services/place.ts";
import {
  ElevationService,
  MaxZoomService,
  StreetViewCoverageLayer,
  StreetViewPanorama,
  StreetViewService,
} from "./services/streetView.ts";

defineElements();
definePlaceElement();
defineMapElement();

const geometry = { spherical, encoding, poly };
const marker = {
  AdvancedMarkerElement,
  PinElement,
  Marker,
  Animation: constants.Animation,
  CollisionBehavior: constants.CollisionBehavior,
};
const drawing = { DrawingManager, OverlayType };
const visualization = { HeatmapLayer };

/**
 * Everything a site finds under `google.maps`.
 *
 * What we can't do isn't here, not even as an empty class: libraries look whether it is there and
 * take another way (deck.gl without `WebGLOverlayView`), or trust it and show nothing.
 */
export const maps = {
  ...constants,
  version: "3.99.owm",
  event,
  LatLng,
  LatLngBounds,
  Point,
  Size,
  MVCObject,
  MVCArray,
  Map: GoogleMap,
  MapElement,
  Settings,
  MapTypeRegistry,
  StyledMapType,
  ImageMapType,
  Marker,
  MarkerImage,
  InfoWindow,
  OverlayView,
  Polyline,
  Polygon,
  Circle,
  Rectangle,
  Geocoder,
  Data,
  GroundOverlay,
  KmlLayer,
  TrafficLayer,
  TransitLayer,
  BicyclingLayer,
  DirectionsService,
  DirectionsRenderer,
  DistanceMatrixService,
  ElevationService,
  MaxZoomService,
  StreetViewService,
  StreetViewPanorama,
  StreetViewCoverageLayer,
  geometry,
  places,
  marker,
  drawing,
  visualization,
};

type Maps = typeof maps;
const pick = <K extends keyof Maps>(...keys: K[]) =>
  Object.fromEntries(keys.map((k) => [k, maps[k]])) as Pick<Maps, K>;

/** `google.maps.importLibrary(name)`: everything is here already, sorted into the libraries. */
export async function importLibrary(name: string): Promise<object> {
  switch (name) {
    case "core":
      return pick(
        "ColorScheme",
        "ControlPosition",
        "event",
        "Settings",
        "LatLng",
        "LatLngBounds",
        "MapTypeId",
        "MVCArray",
        "MVCObject",
        "Point",
        "Size",
        "SymbolPath",
        "UnitSystem",
      );
    case "maps":
      return pick(
        "Map",
        "MapElement",
        "InfoWindow",
        "MapTypeRegistry",
        "StyledMapType",
        "ImageMapType",
        "OverlayView",
        "Polyline",
        "Polygon",
        "Circle",
        "Rectangle",
        "Data",
        "GroundOverlay",
        "KmlLayer",
        "TrafficLayer",
        "TransitLayer",
        "BicyclingLayer",
        "MapTypeId",
        "MapTypeControlStyle",
        "ControlPosition",
        "RenderingType",
        "StrokePosition",
      );
    case "marker":
      return marker;
    case "geocoding":
      return pick("Geocoder", "GeocoderStatus", "GeocoderLocationType");
    case "geometry":
      return geometry;
    case "places":
      return places;
    case "drawing":
      return drawing;
    case "visualization":
      return visualization;
    case "routes":
      return pick(
        "DirectionsRenderer",
        "DirectionsService",
        "DirectionsStatus",
        "DistanceMatrixService",
        "DistanceMatrixStatus",
        "DistanceMatrixElementStatus",
        "TravelMode",
        "TrafficModel",
        "TransitMode",
        "TransitRoutePreference",
        "VehicleType",
      );
    case "elevation":
      return pick("ElevationService", "ElevationStatus");
    case "streetView":
      return pick(
        "StreetViewCoverageLayer",
        "StreetViewPanorama",
        "StreetViewPreference",
        "StreetViewService",
        "StreetViewSource",
        "StreetViewStatus",
      );
    default:
      tell(`the library "${name}" isn't available`);
      return {};
  }
}
