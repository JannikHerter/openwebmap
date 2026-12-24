// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { maps } from "../src/namespace.ts";
import { readApi } from "./api.ts";

const api = readApi();
const find = (path: string) =>
  path
    .split(".")
    .reduce<unknown>((o, key) => (o as Record<string, unknown> | undefined)?.[key], maps);

const ours = api.classes.filter((c) => typeof find(c.name) === "function");
const missing = { classes: [] as string[], members: [] as string[] };
for (const c of api.classes) {
  const own = find(c.name);
  if (typeof own !== "function") {
    missing.classes.push(c.name);
    continue;
  }
  for (const m of c.methods) if (!(m in own.prototype)) missing.members.push(`${c.name}#${m}`);
  for (const m of c.statics) if (!(m in own)) missing.members.push(`${c.name}.${m}`);
}

describe("the documented API", () => {
  it("is read from the types", () => {
    expect(api.classes.length).toBeGreaterThan(100);
    expect(api.classes.find((c) => c.name === "Marker")?.methods).toContain("setPosition");
  });

  it("has its values: a site compares with them and stores them", () => {
    const wrong = api.enums.flatMap(({ name, values }) => {
      const own = find(name) as Record<string, unknown> | undefined;
      if (!own) return [];
      // (all zero: the types don't say the numbers, only that there are such names)
      if (Object.keys(values).length > 1 && Object.values(values).every((v) => v === 0))
        return Object.keys(values).filter((key) => !(key in own));
      return Object.entries(values)
        .filter(([key, value]) => own[key] !== value)
        .map(([key, value]) => `${name}.${key}: ${own[key]} instead of ${value}`);
    });
    expect(wrong).toEqual([]);
  });

  it("inherits like the API's classes", () => {
    const wrong = ours.filter((c) => {
      const parent = c.parent && find(c.parent);
      if (typeof parent !== "function") return false;
      const own = find(c.name) as { prototype: object };
      return !(own.prototype instanceof parent);
    });
    expect(wrong.map((c) => c.name)).toEqual([]);
  });

  /** What isn't there is written down, so that it is a decision (docs of the layer list it too). */
  it("has every member of the classes we have, but for these", () => {
    expect(missing.members).toMatchInlineSnapshot(`
      [
        "Data#getControlPosition",
        "Data#getControls",
        "Data#getDrawingMode",
        "Data#setControlPosition",
        "Data#setControls",
        "Data#setDrawingMode",
        "Map#getDatasetFeatureLayer",
        "Map#getHeadingInteractionEnabled",
        "Map#getInternalUsageAttributionIds",
        "Map#getTiltInteractionEnabled",
        "Map#setHeadingInteractionEnabled",
        "Map#setTiltInteractionEnabled",
      ]
    `);
  });
  it("has no class of these names", () => {
    expect(missing.classes).toMatchInlineSnapshot(`
      [
        "AnalyticsEvent",
        "LatLngAltitude",
        "MapElement",
        "MapsNetworkError",
        "MapsRequestError",
        "MapsServerError",
        "Orientation3D",
        "Settings",
        "Vector3D",
        "WebGLOverlayView",
        "ZoomChangeEvent",
        "addressValidation.Address",
        "addressValidation.AddressComponent",
        "addressValidation.AddressMetadata",
        "addressValidation.AddressValidation",
        "addressValidation.Geocode",
        "addressValidation.USPSAddress",
        "addressValidation.USPSData",
        "addressValidation.Verdict",
        "airQuality.AirQualityMeterElement",
        "journeySharing.FleetEngineDeliveryFleetLocationProvider",
        "journeySharing.FleetEngineDeliveryVehicleLocationProvider",
        "journeySharing.FleetEngineFleetLocationProvider",
        "journeySharing.FleetEngineShipmentLocationProvider",
        "journeySharing.FleetEngineTripLocationProvider",
        "journeySharing.FleetEngineVehicleLocationProvider",
        "journeySharing.JourneySharingMapView",
        "journeySharing.LocationProvider",
        "journeySharing.PollingLocationProvider",
        "maps3d.CirclePathElement",
        "maps3d.FlattenerElement",
        "maps3d.Label3DElement",
        "maps3d.LocationClickEvent",
        "maps3d.LocationPointerEvent",
        "maps3d.Map3DElement",
        "maps3d.Marker3DElement",
        "maps3d.Marker3DInteractiveElement",
        "maps3d.MarkerElement",
        "maps3d.MarkerInteractiveElement",
        "maps3d.Model3DElement",
        "maps3d.Model3DInteractiveElement",
        "maps3d.PlaceClickEvent",
        "maps3d.Polygon3DElement",
        "maps3d.Polygon3DInteractiveElement",
        "maps3d.Polyline3DElement",
        "maps3d.Polyline3DInteractiveElement",
        "maps3d.PopoverElement",
        "maps3d.SteadyChangeEvent",
        "marker.AdvancedMarkerClickEvent",
        "places.AccessibilityOptions",
        "places.AddressComponent",
        "places.AddressDescriptor",
        "places.AdvancedPlaceDetailsCompactElement",
        "places.AdvancedPlaceDetailsElement",
        "places.AdvancedPlaceItemElement",
        "places.AdvancedPlaceListElement",
        "places.AdvancedPlaceSearchElement",
        "places.Area",
        "places.Attribution",
        "places.AuthorAttribution",
        "places.AutocompleteSuggestion",
        "places.BasicPlaceAutocompleteElement",
        "places.ConnectorAggregation",
        "places.ConsumerAlert",
        "places.ConsumerAlertDetails",
        "places.ContentBlock",
        "places.EVChargeAmenitySummary",
        "places.EVChargeOptions",
        "places.FormattableText",
        "places.FuelOptions",
        "places.FuelPrice",
        "places.GenerativeSummary",
        "places.GoogleMapsLinks",
        "places.Landmark",
        "places.Money",
        "places.NeighborhoodSummary",
        "places.OpeningHours",
        "places.OpeningHoursPeriod",
        "places.OpeningHoursPoint",
        "places.ParkingOptions",
        "places.PaymentOptions",
        "places.Photo",
        "places.Place",
        "places.PlaceAccessibleEntranceIconElement",
        "places.PlaceActionEvent",
        "places.PlaceAddressElement",
        "places.PlaceAllContentElement",
        "places.PlaceAttributionElement",
        "places.PlaceAutocompleteElement",
        "places.PlaceButtonElement",
        "places.PlaceContentConfigElement",
        "places.PlaceContextualElement",
        "places.PlaceContextualListConfigElement",
        "places.PlaceDetailsCompactElement",
        "places.PlaceDetailsElement",
        "places.PlaceDetailsLocationRequestElement",
        "places.PlaceDetailsPlaceRequestElement",
        "places.PlaceFeatureListElement",
        "places.PlaceItemElement",
        "places.PlaceLinkElement",
        "places.PlaceMediaElement",
        "places.PlaceNameElement",
        "places.PlaceNearbySearchRequestElement",
        "places.PlaceOpeningHoursElement",
        "places.PlaceOpenNowStatusElement",
        "places.PlacePhoneNumberElement",
        "places.PlacePinElement",
        "places.PlacePlusCodeElement",
        "places.PlacePopularTimesElement",
        "places.PlacePrediction",
        "places.PlacePredictionSelectEvent",
        "places.PlacePriceElement",
        "places.PlaceRatingElement",
        "places.PlaceReviewsElement",
        "places.PlaceReviewSummaryElement",
        "places.PlaceSearchElement",
        "places.PlaceSelectEvent",
        "places.PlaceStandardContentElement",
        "places.PlaceSummaryElement",
        "places.PlaceTextSearchRequestElement",
        "places.PlaceTypeElement",
        "places.PlaceTypeSpecificHighlightsElement",
        "places.PlaceWebsiteElement",
        "places.PlusCode",
        "places.PostalAddress",
        "places.PriceRange",
        "places.Review",
        "places.ReviewSummary",
        "places.SecondaryOpeningHours",
        "places.StringRange",
        "places.TimeZone",
        "places.TransitAgency",
        "places.TransitIcon",
        "places.TransitLine",
        "places.TransitStation",
        "places.TransitStop",
        "routes.DirectionalLocation",
        "routes.FallbackInfo",
        "routes.GeocodedWaypoint",
        "routes.GeocodingResults",
        "routes.MultiModalSegment",
        "routes.PolylineDetailInfo",
        "routes.PolylineDetails",
        "routes.Route",
        "routes.Route3DElement",
        "routes.RouteLeg",
        "routes.RouteLegLocalizedValues",
        "routes.RouteLegStep",
        "routes.RouteLegStepLocalizedValues",
        "routes.RouteLegTravelAdvisory",
        "routes.RouteLocalizedValues",
        "routes.RouteMatrix",
        "routes.RouteMatrixItem",
        "routes.RouteMatrixItemError",
        "routes.RouteMatrixItemLocalizedValues",
        "routes.RouteMatrixRow",
        "routes.RouteTravelAdvisory",
        "routes.SpeedReadingInterval",
        "routes.StepsOverview",
        "routes.TollInfo",
        "routes.TransitAgency",
        "routes.TransitDetails",
        "routes.TransitLine",
        "routes.TransitStop",
        "routes.TransitVehicle",
      ]
    `);
  });
  it("has every function and constant, but for these", () => {
    expect(api.functions.filter((f) => find(f) === undefined)).toMatchInlineSnapshot(`
      [
        "importLibrary",
        "importLibrary",
        "geometry.spherical.traversePath",
      ]
    `);
  });
  it("has every enumeration, but for these", () => {
    expect(
      api.enums.filter((e) => find(e.name) === undefined).map((e) => e.name),
    ).toMatchInlineSnapshot(`
      [
        "Containment",
        "ExtraGeocodeComputation",
        "FeatureType",
        "MapsNetworkErrorEndpoint",
        "RPCStatus",
        "SpatialRelationship",
        "addressValidation.ConfirmationLevel",
        "addressValidation.Granularity",
        "addressValidation.PossibleNextAction",
        "journeySharing.AutomaticViewportMode",
        "journeySharing.DeliveryVehicleStopState",
        "journeySharing.FleetEngineServiceType",
        "journeySharing.Speed",
        "journeySharing.TripType",
        "journeySharing.VehicleNavigationStatus",
        "journeySharing.VehicleState",
        "journeySharing.VehicleType",
        "journeySharing.WaypointType",
        "maps3d.AltitudeMode",
        "maps3d.AutofitsCameraAnimation",
        "maps3d.GestureHandling",
        "maps3d.MapMode",
        "maps3d.QualityMode",
        "places.ActionButtonPosition",
        "places.ActionLinkType",
        "places.AttributionColor",
        "places.Containment",
        "places.EVConnectorType",
        "places.FuelType",
        "places.MediaSize",
        "places.PlaceContextualListLayout",
        "places.PlaceDetailsOrientation",
        "places.PlacePinIcon",
        "places.PlaceSearchAttributionPosition",
        "places.PlaceSearchOrientation",
        "places.PriceLevel",
        "places.SearchByTextRankPreference",
        "places.SearchNearbyRankPreference",
        "places.SpatialRelationship",
        "places.TransitVehicleType",
        "routes.ComputeRouteMatrixExtraComputation",
        "routes.ComputeRoutesExtraComputation",
        "routes.FallbackReason",
        "routes.FallbackRoutingMode",
        "routes.PolylineQuality",
        "routes.ReferenceRoute",
        "routes.RoadFeatureState",
        "routes.RouteLabel",
        "routes.RouteMatrixItemCondition",
        "routes.RoutingPreference",
        "routes.Speed",
        "routes.VehicleEmissionType",
      ]
    `);
  });
});
