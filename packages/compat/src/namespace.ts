import { tell } from "./base/env.ts";
import { event } from "./base/event.ts";
import { LatLng, LatLngBounds, Point, Size } from "./base/latlng.ts";
import { MVCArray, MVCObject } from "./base/mvc.ts";
import * as constants from "./constants.ts";
import { encoding, poly } from "./geometry/poly.ts";
import { spherical } from "./geometry/spherical.ts";
import { GoogleMap, MapTypeRegistry } from "./map/map.ts";
import { ImageMapType, StyledMapType } from "./map/tiles.ts";
import { InfoWindow } from "./overlays/infoWindow.ts";
import { Marker, MarkerImage } from "./overlays/marker.ts";
import { OverlayView } from "./overlays/overlayView.ts";
import { Circle, Polygon, Polyline, Rectangle } from "./overlays/shapes.ts";
import { Geocoder } from "./services/geocoder.ts";

const geometry = { spherical, encoding, poly };

/** Everything a site finds under `google.maps`. */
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
  geometry,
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
        "InfoWindow",
        "MapTypeRegistry",
        "StyledMapType",
        "ImageMapType",
        "OverlayView",
        "Polyline",
        "Polygon",
        "Circle",
        "Rectangle",
        "MapTypeId",
        "MapTypeControlStyle",
        "ControlPosition",
        "RenderingType",
        "StrokePosition",
      );
    case "marker":
      return pick("Marker", "Animation", "CollisionBehavior");
    case "geocoding":
      return pick("Geocoder", "GeocoderStatus", "GeocoderLocationType");
    case "geometry":
      return geometry;
    default:
      tell(`the library "${name}" isn't available`);
      return {};
  }
}
