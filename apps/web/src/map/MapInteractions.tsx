import type * as maplibregl from "maplibre-gl";
import type { MapMouseEvent, MapTouchEvent } from "maplibre-gl";
import { type Dispatch, useEffect, useLayoutEffect, useRef } from "react";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { language, t } from "../lib/i18n.ts";
import { editParked, isMovingParked, parkHere } from "../parking/parked.ts";
import { kindLabel } from "../place/osmLabels.ts";
import { OVERTURE_SOURCE } from "../place/overture.ts";
import { resolveTapped, savedTapped, withResolved } from "../place/saved.ts";
import { SAVED_LAYER, SAVED_NAMES_LAYER, savedAt } from "../place/savedOnMap.ts";
import { changeSaved, readSaved } from "../place/savedStore.ts";
import { type Place, reverseGeocodeAll, searchPlaces, tidyName } from "../search/photon.ts";
import { type Action, useAppState, useDispatch } from "../state.tsx";
import { openStreetPhotos } from "../street/open.ts";
import { usePanelView } from "../ui/tripCard.ts";
import { tapWarnings } from "../weather/warningsTap.ts";
import { occluded, POI_LAYERS } from "./basemap/pois.ts";
import { gl } from "./gl.ts";
import { buildingAt, houseIn, type Outline } from "./house.ts";
import { useMap } from "./MapView.tsx";
import { TRANSIT_CLICK_LAYERS } from "./transitLayer.ts";

/** Town, region and country names of the basemap (Protomaps layers). */
const PLACE_LABELS = ["places_locality", "places_subplace", "places_region", "places_country"];

/**
 * A traffic report drawn at the point: its popup wins over the other overlays' handlers (a
 * route's list, the street photo viewer, an alternative route, a result dot), else two
 * would act on one click.
 */
export function trafficReportAt(map: maplibregl.Map, point: { x: number; y: number }): boolean {
  if (!map.getLayer("owm-events-icon")) return false;
  return map.queryRenderedFeatures([point.x, point.y], { layers: ["owm-events-icon"] }).length > 0;
}

/** A dot at the point that opens something of its own: the lines and areas around it yield. */
export function dotAt(map: maplibregl.Map, point: { x: number; y: number }): boolean {
  if (trafficReportAt(map, point)) return true;
  if (!map.getLayer("owm-signs-hit")) return false;
  return map.queryRenderedFeatures([point.x, point.y], { layers: ["owm-signs-hit"] }).length > 0;
}

// MapLibre hit-tests the full line, including gaps between walking dots.
export const ROUTE_ALTERNATIVES = ["owm-route-alt", "owm-walk-alt-casing"];

/** Layers that handle a click on them themselves: the map's own click does nothing there. */
export const OVERLAY_LAYERS = [
  "owm-events-icon",
  "owm-flow-line",
  ...ROUTE_ALTERNATIVES,
  // they open the street photo viewer / the route's popup themselves
  "owm-street-sequences",
  "owm-street-pictures",
  "owm-street-picture-hit",
  "owm-street-tile-pictures",
  "owm-street-tile-picture-hit",
  "owm-street-hit",
  // it opens the question about the sign
  "owm-signs-hit",
  "owm-routes-hiking",
  "owm-routes-cycling",
  // a station of the air quality layer opens its own popup
  "owm-air-stations",
  // CategoryPanel opens the result with its list for Back
  "owm-nearby-dots",
];

const POINTER_LAYERS = [
  ...POI_LAYERS,
  ...OVERLAY_LAYERS,
  ...TRANSIT_CLICK_LAYERS,
  SAVED_LAYER,
  SAVED_NAMES_LAYER,
];

/**
 * Public transport lines (their popup: RoutePopups) give way to a place under the click, the
 * stops on the track, and in directions to the click that picks a spot: most main roads
 * carry a bus line.
 */
export function transitLineYields(
  map: maplibregl.Map,
  point: { x: number; y: number },
  view: string,
): boolean {
  return view === "directions" || !!savedAt(map, point) || poiAt(map, point) !== undefined;
}

/** A pin at a spot of the map, named by its coordinates until its address is known. */
function pinAt(lngLat: LngLat): Place {
  return {
    id: `pin:${lngLat[0].toFixed(6)},${lngLat[1].toFixed(6)}`,
    name: `${lngLat[1].toFixed(5)}, ${lngLat[0].toFixed(5)}`,
    lngLat,
    isPin: true,
  };
}

/** The pin named after the nearest place of the index, if that is close by. */
function namedPin(pin: Place, nearest: Place | undefined): Place {
  if (!nearest || distanceM(nearest.lngLat, pin.lngLat) >= 60) return pin;
  return {
    ...pin,
    name: nearest.name,
    namedNear: true,
    ...(nearest.address ? { address: nearest.address } : {}),
    ...(nearest.country ? { country: nearest.country } : {}),
  };
}

/** Places nearest a point, none when the search can't be reached. */
const nearbyAt = (lngLat: LngLat, limit: number) =>
  reverseGeocodeAll(lngLat, limit).catch(() => [] as Place[]);

async function labelPin(pin: Place): Promise<Place> {
  return namedPin(pin, (await nearbyAt(pin.lngLat, 1))[0]);
}

/** Route to the exact coordinates immediately. Only the pin's label needs the geocoder. */
export function routePin(
  lngLat: LngLat,
  dispatch: Dispatch<Action>,
  action: (pin: Place) => Action,
) {
  const pin = pinAt(lngLat);
  dispatch(action(pin));
  void labelPin(pin).then((place) => {
    if (place !== pin) dispatch({ type: "nameWaypoint", pin, place });
  });
}

/**
 * Looks up a basemap POI in the geocoder to get its address and OSM tags: the place the label
 * surely is (`resolveTapped`), or the tapped one as it is.
 */
async function enrichPoi(tapped: Place): Promise<Place> {
  try {
    const results = await searchPlaces(tapped.name, { near: tapped.lngLat, zoom: 17, limit: 5 });
    return resolveTapped(tapped.name, tapped, results) ?? tapped;
  } catch {
    return tapped;
  }
}

interface MapPoi {
  name: string;
  lngLat: LngLat;
  kind?: string;
  named: boolean;
  /** An Overture place's source (place/overture.ts). */
  overture?: string;
}

/**
 * The map POI under a click: icons are small, so a few pixels around the point count, and
 * the nearest wins. One without a name (a bench, bicycle parking) is named by its kind; the
 * pointer cursor shows over those too, so they have to open something.
 */
export function poiAt(map: maplibregl.Map, point: { x: number; y: number }): MapPoi | undefined {
  const r = 6;
  const features = map.queryRenderedFeatures(
    [
      [point.x - r, point.y - r],
      [point.x + r, point.y + r],
    ],
    { layers: POI_LAYERS.filter((l) => map.getLayer(l)) },
  );
  let best: MapPoi | undefined;
  let bestD = Number.POSITIVE_INFINITY;
  for (const f of features) {
    // hidden behind a 3D building: not there for a click either
    if (f.geometry.type !== "Point" || occluded(f)) continue;
    const lngLat = f.geometry.coordinates as LngLat;
    const kind = f.properties?.kind ? String(f.properties.kind) : undefined;
    const label = f.properties?.name ? tidyName(String(f.properties.name)) : undefined;
    const name = label ?? kindLabel(kind ? `amenity=${kind}` : undefined);
    if (!name) continue;
    const p = map.project(lngLat);
    // a named one wins over a nameless one at about the same spot
    const d = Math.hypot(p.x - point.x, p.y - point.y) + (label ? 0 : 4);
    if (d < bestD) {
      bestD = d;
      // a place from Overture Maps (the extra POI layer): its source, for the card's credit
      const overture = f.properties?.overture ? String(f.properties.overture) : undefined;
      best = {
        name,
        lngLat,
        named: !!label,
        ...(kind ? { kind } : {}),
        ...(overture ? { overture } : {}),
      };
    }
  }
  return best;
}

/**
 * A place that was saved as a bare label of the map (offline), as that label: a click still asks
 * the search index for it, to become the place it is.
 */
function savedLabel(p: Place): MapPoi | undefined {
  if (!p.id.startsWith("poi:")) return undefined;
  const kind = p.category?.split("=")[1];
  const overture = p.tags?.[OVERTURE_SOURCE];
  return {
    name: p.name,
    lngLat: p.lngLat,
    named: p.name !== kindLabel(p.category),
    ...(kind ? { kind } : {}),
    ...(overture ? { overture } : {}),
  };
}

function menuButton(label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

export function MapInteractions() {
  const map = useMap();
  const { picking, waypoints, view, place, measure, pendingLabel, gpxPreview } = useAppState();
  const panelView = usePanelView();
  const dispatch = useDispatch();
  const stateRef = useRef({ waypoints, view, panelView, place, measure, pendingLabel, gpxPreview });
  stateRef.current = { waypoints, view, panelView, place, measure, pendingLabel, gpxPreview };

  // Choosing the same stop again must not revive a cancelled click's address lookup.
  const activePick = useRef<{ index: number }>(undefined);
  useLayoutEffect(() => {
    if (picking === undefined) return;
    activePick.current = { index: picking };
    return () => {
      activePick.current = undefined;
    };
  }, [picking]);

  useEffect(() => {
    if (!map) return;
    const menu = new gl.Popup({ closeButton: false, className: "context-menu", offset: 4 });

    // Two taps can drop different pins at the same spot. Back/Forward can also restore
    // a copy of a pin, so comparing the card to the original object would miss it.
    const pendingPins = new Map<string, Place>();

    /**
     * A pin's card at once; its address fills in when the lookup answers. Tapped on a building
     * with an address, the card becomes that house, as if its address had been searched.
     */
    const showPin = async (pin: Place, building?: Outline) => {
      const { id, lngLat } = pin;
      pendingPins.set(id, pin);
      dispatch({ type: "showPlace", place: pin, tapped: true });
      // a few: the building's own address isn't always the nearest point (a shop at its door)
      const nearby = await nearbyAt(lngLat, building ? 5 : 1);
      const label = namedPin(pin, nearby[0]);
      const current = pendingPins.get(id) === pin;
      if (current) pendingPins.delete(id);
      const now = stateRef.current;
      if (!current || now.view !== "place" || now.place?.id !== id) {
        // added to the trip meanwhile: the stop gets the name
        dispatch({ type: "nameWaypoint", pin, place: label });
        return;
      }
      const house = building && houseIn(nearby, building);
      // saved while the lookup ran: the bookmark is that house too
      if (house) changeSaved((prev) => withResolved(prev, id, house));
      dispatch({ type: "showPlace", place: house ?? label, ...(house && { resolves: id }) });
    };

    const openMenu = (lngLat: LngLat) => {
      const root = document.createElement("div");
      // focus in the menu (opened by keyboard, or focused by MapLibre after a right click): the
      // map gets it back before the entry acts, so a dialog it opens returns there and the next
      // key goes to the map (no ring or badges after a mouse: not :focus-visible)
      const close = () => {
        const keyboard = root.contains(document.activeElement);
        menu.remove();
        if (keyboard) map.getCanvas().focus({ preventScroll: true });
      };
      const run = (fn: (place: Place) => Action) => () => {
        close();
        routePin(lngLat, dispatch, fn);
      };
      const { waypoints: wps, view: v, panelView: panel } = stateRef.current;
      const inDirections = panel === "directions" && !stateRef.current.gpxPreview;
      // as a click on an empty spot: the card at once (it takes keyboard focus: MapKeyboard
      // looks for data-opens-card)
      const whatsHere = menuButton(t("whatsHere"), () => {
        close();
        void showPin(pinAt(lngLat));
      });
      whatsHere.dataset.opensCard = "";
      root.append(
        menuButton(
          t("directionsFromHere"),
          run((place) =>
            inDirections
              ? { type: "setWaypoint", index: 0, place }
              : { type: "openDirections", from: place },
          ),
        ),
        menuButton(
          t("directionsToHere"),
          run((place) =>
            inDirections
              ? { type: "setWaypoint", index: wps.length - 1, place }
              : { type: "openDirections", to: place },
          ),
        ),
        whatsHere,
        menuButton(t("streetPhotosHere"), () => {
          close();
          openStreetPhotos(lngLat);
        }),
        menuButton(t("measureDistance"), () => {
          close();
          dispatch({ type: "startMeasure", at: lngLat });
        }),
        // (not while driving: a card or the form would end the navigation)
        ...(v === "navigating"
          ? []
          : [
              menuButton(t("parkedHere"), () => {
                close();
                dispatch({ type: "showPlace", place: parkHere(lngLat) });
              }),
              menuButton(t("addPlaceMapMenu"), () => {
                close();
                dispatch({ type: "openAddPlace", lngLat });
              }),
            ]),
        menuButton(t("reportMapProblem"), () => {
          close();
          dispatch({ type: "openReport", lngLat });
        }),
      );
      // Escape closes it, as other menus (it has no × to tab to)
      root.addEventListener("keydown", (e) => {
        if (e.key === "Escape") menu.remove();
      });
      // Windows sends the menu key's own contextmenu on keyup, to the focused menu button: not
      // the browser's menu on top of ours
      root.addEventListener("contextmenu", (e) => e.preventDefault());
      menu.setLngLat(lngLat).setDOMContent(root).addTo(map);
    };

    const onClick = async (e: MapMouseEvent) => {
      menu.remove();
      // Even an empty spot at overview zoom (no new pin) dismisses a pending label.
      if (stateRef.current.view === "place" && stateRef.current.pendingLabel)
        dispatch({ type: "closePlace" });
      const lngLat: LngLat = [e.lngLat.lng, e.lngLat.lat];
      if (stateRef.current.measure) {
        dispatch({ type: "measureAdd", at: lngLat });
        return;
      }
      // "Add a missing place": a tap puts its pin there (on a shop's label too)
      if (stateRef.current.view === "addPlace") {
        dispatch({ type: "moveAddPlace", lngLat });
        return;
      }
      // "Move" on the parked car's card: its pin goes there
      if (isMovingParked()) {
        editParked({ lngLat });
        return;
      }
      const pick = activePick.current;
      if (pick) {
        const set = (place: Place): Action => ({ type: "setWaypoint", index: pick.index, place });
        if (stateRef.current.waypoints[pick.index]) {
          // Keep the existing stop and route while the replacement can still be cancelled.
          const place = await labelPin(pinAt(lngLat));
          if (activePick.current === pick) dispatch(set(place));
        } else {
          routePin(lngLat, dispatch, set);
        }
        return;
      }
      // ignore clicks handled by overlay layers
      const overlays = map.queryRenderedFeatures(e.point, {
        layers: OVERLAY_LAYERS.filter((l) => map.getLayer(l)),
      });
      if (overlays.length) return;
      const { panelView: currentView, waypoints: wps } = stateRef.current;
      if (currentView === "navigating") return;
      // one of the user's own places: that one, not the map's label near it
      const mine = savedAt(map, e.point);
      const poi = mine ? savedLabel(mine) : poiAt(map, e.point);
      // a public transport line under the click: its popup, unless the line gives way
      const lines = TRANSIT_CLICK_LAYERS.filter((l) => map.getLayer(l));
      const onLine = lines.length && map.queryRenderedFeatures(e.point, { layers: lines }).length;
      if (onLine && !transitLineYields(map, e.point, currentView)) return;

      // Directions: a click fills the next empty field (start, then destination). With all of
      // them filled it shows what is there, as elsewhere: the trip stays, under the card.
      if (currentView === "directions" && !stateRef.current.gpxPreview && wps.includes(null)) {
        const set = (place: Place): Action => ({ type: "fillNextWaypoint", basedOn: wps, place });
        if (mine) {
          dispatch(set(mine));
        } else if (poi) {
          dispatch(
            set({ id: `poi:${poi.name}:${lngLat.join(",")}`, name: poi.name, lngLat: poi.lngLat }),
          );
        } else {
          routePin(lngLat, dispatch, set);
        }
        return;
      }

      // a stop's own pin covers the spot under it
      const target = e.originalEvent.target as Element | null;
      if (target?.closest?.(".marker.start, .marker.via, .marker.end")) return;

      if (mine && !poi) {
        dispatch({ type: "showPlace", place: mine, tapped: true });
        return;
      }

      // A town's name on the map: that town (searched by its name there), not a pin next to it
      const label = poi
        ? undefined
        : map
            .queryRenderedFeatures(e.point, {
              layers: PLACE_LABELS.filter((l) => map.getLayer(l)),
            })
            .find((f) => f.properties?.name);
      if (label && label.geometry.type === "Point") {
        const at = label.geometry.coordinates as LngLat;
        const props = label.properties;
        const name = String(props.name);
        const results = searchPlaces(name, { near: at, zoom: 10, limit: 3 }).catch(
          () => [] as Place[],
        );
        // Show the spelling on the map (labelText), still search by the local name.
        const tapped: Place = {
          id: `label:${name}`,
          name: String(
            props[`name:${language}`] ?? ("script" in props ? props["name:en"] : undefined) ?? name,
          ),
          lngLat: at,
          ...(props.kind === "locality" && props.kind_detail
            ? { category: `place=${props.kind_detail}` }
            : {}),
        };
        dispatch({ type: "showLabel", label: tapped });
        const town = (await results).find((p) => distanceM(p.lngLat, at) < 20_000);
        dispatch({
          type: "showPlace",
          forLabel: tapped,
          place: town ?? tapped,
        });
        return;
      }
      // zoomed out to a country, a pin "here" is a random field: nothing to show
      // (but the weather warnings there, when their layer is on)
      if (!poi && map.getZoom() < 9) return tapWarnings(lngLat);

      if (!poi) {
        // Empty spot: drop a pin and show what's here (address resolves a moment later); on a
        // house: that house
        const building = buildingAt(map, e.point, lngLat);
        const pin = pinAt(building?.lngLat ?? lngLat);
        tapWarnings(lngLat, pin.id);
        await showPin(pin, building?.outline);
        return;
      }
      if (poi) {
        const { lngLat: coords, name, kind, overture } = poi;
        const provisionalId = `poi:${name}:${coords[0].toFixed(6)},${coords[1].toFixed(6)}`;
        const tapped: Place = {
          id: provisionalId,
          name,
          lngLat: coords,
          ...(kind ? { category: `amenity=${kind}` } : {}),
          ...(overture ? { tags: { [OVERTURE_SOURCE]: overture } } : {}),
        };
        // saved already: that one at once (its star filled), also offline. A nameless one
        // ("Bicycle parking") only by its own spot, not by a name others of its kind share.
        // Saved as a bare label of the map (offline): still asked of the index below
        const savedPlaces = readSaved();
        const known = poi.named
          ? savedTapped(name, tapped, savedPlaces)
          : savedPlaces.find((p) => p.id === provisionalId);
        if (known && !known.id.startsWith("poi:")) {
          dispatch({ type: "showPlace", place: known, tapped: true });
          return;
        }
        const card = known ?? tapped;
        dispatch({
          type: "showPlace",
          place: card,
          tapped: true,
          ...(poi.named ? { lookingUp: true } : {}),
        });
        // a nameless one (a bench, bicycle parking) isn't in the search index by name: the
        // address of the spot is what there is to add
        // (asked for where the label was tapped, not where a bookmark of it lies: a stop
        // across the street is no nearer for it)
        const enriched = poi.named
          ? await enrichPoi(tapped)
          : await labelPin(pinAt(coords)).then((p) => ({
              id: provisionalId,
              name,
              lngLat: coords,
              ...(kind ? { category: `amenity=${kind}` } : {}),
              ...(p.address ? { address: p.address } : !p.isPin ? { address: p.name } : {}),
            }));
        // The user may have clicked another POI (or closed the card) in the meantime:
        // only replace the place this lookup was started for.
        const now = stateRef.current;
        if (now.view === "place" && now.place?.id === card.id) {
          // not surely any place of the index: the card (and a bookmark) stay as they are, and
          // its photos are asked for now: no tags will follow (PlaceMedia waits for them)
          if (poi.named && enriched === tapped) {
            dispatch({ type: "lookedUp", id: card.id });
            return;
          }
          // saved while the lookup ran (or before, offline): the bookmark goes where the card goes
          changeSaved((prev) => withResolved(prev, card.id, enriched));
          dispatch({ type: "showPlace", place: enriched });
        }
      }
    };

    // MapLibre fires contextmenu for a long press as well as a right click. Lifting the
    // finger mustn't also click the POI under it and close the menu.
    let openedDuringPress = false;
    const onTouchStart = () => {
      openedDuringPress = false;
    };
    const onContext = (e: MapMouseEvent) => {
      e.preventDefault();
      openedDuringPress = true;
      openMenu([e.lngLat.lng, e.lngLat.lat]);
    };
    const onTouchEnd = (e: MapTouchEvent) => {
      if (openedDuringPress) e.originalEvent.preventDefault();
    };

    // MapLibre runs a hit test for every layer's enter and leave listener on every
    // mouse move. One query covers all the clickable layers, including overlaps.
    const canvas = map.getCanvas();
    const onMove = ({ point }: MapMouseEvent) => {
      if (activePick.current || stateRef.current.measure || isMovingParked()) return;
      const layers = POINTER_LAYERS.filter((id) => map.getLayer(id));
      const hits = map.queryRenderedFeatures(point, { layers });
      const clickable = hits.some((f) => !POI_LAYERS.includes(f.layer.id) || !occluded(f));
      const cursor = clickable ? "pointer" : "";
      if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
    };
    const onLeave = () => {
      if (canvas.style.cursor === "pointer") canvas.style.cursor = "";
    };

    map.on("click", onClick);
    map.on("contextmenu", onContext);
    map.on("touchstart", onTouchStart);
    map.on("touchend", onTouchEnd);
    map.on("mousemove", onMove);
    map.on("mouseout", onLeave);
    return () => {
      map.off("click", onClick);
      map.off("contextmenu", onContext);
      map.off("touchstart", onTouchStart);
      map.off("touchend", onTouchEnd);
      map.off("mousemove", onMove);
      map.off("mouseout", onLeave);
      onLeave();
      menu.remove();
    };
  }, [map, dispatch]);

  useEffect(() => {
    if (!map) return;
    map.getCanvas().style.cursor = picking !== undefined || measure ? "crosshair" : "";
  }, [map, picking, measure]);

  return null;
}
