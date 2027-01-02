import type { MapGeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { kindLabel } from "../place/osmLabels.ts";
import { SAVED_LAYER, savedAt } from "../place/savedOnMap.ts";
import { tidyName } from "../search/photon.ts";
import { useAppState } from "../state.tsx";
import { eventTitle } from "../traffic/labels.ts";
import { pickedReport } from "../traffic/TrafficLayer.tsx";
import { isMobile, mapPadding } from "../ui/layout.ts";
import { preloadShortcuts, ShortcutsDialog } from "../ui/ShortcutsDialog.tsx";
import { occluded, POI_LAYERS } from "./basemap/pois.ts";
import { gl } from "./gl.ts";
import { OVERLAY_LAYERS, poiAt } from "./MapInteractions.tsx";
import { useMap } from "./MapView.tsx";
import {
  badgePlace,
  badgesApart,
  describeView,
  focusReturn,
  type MapItem,
  type MapItemKind,
  numbering,
  pickItems,
} from "./mapA11y.ts";

const INSTRUCTIONS_ID = "owm-map-instructions";
/** How long after a key a card that opens takes focus (it loads lazily, on a slow phone too). */
const FOCUS_CARD_MS = 5000;
const EVENT_LAYER = "owm-events-icon";
const PLACE_LAYERS = ["places_subplace", "places_locality", "places_region", "places_country"];
const NOT_STREETS = /label|casing|shield|oneway|rail|ferry|runway|taxiway|platform|pier/;

/**
 * The middle of the part of the map no panel covers: where Enter "clicks". None when panels
 * cover (almost) all of it: a click there would land on a spot nobody can see.
 */
export function visibleCentre(map: MapLibreMap): { x: number; y: number } | undefined {
  const canvas = map.getCanvas();
  const rect = canvas.getBoundingClientRect();
  const pad = mapPadding(0);
  const left = Math.max(0, (pad.left ?? 0) - rect.left);
  const bar = document.querySelector(".measure-bar")?.getBoundingClientRect();
  const top = Math.max(0, Math.max(pad.top ?? 0, bar?.bottom ?? 0) - rect.top);
  const right = Math.max(0, pad.right ?? 0);
  let bottom = Math.max(0, pad.bottom ?? 0);
  // mapPadding keeps the sheet's usual height while a Trip tools card makes it taller for a
  // while (so the route doesn't jump): here the sheet as it is now
  const sheet = document.querySelector(".panel")?.getBoundingClientRect();
  // a sheet reaching the bottom edge, however tall (not the search bar at the top)
  if (isMobile() && sheet && sheet.height > 0 && sheet.bottom >= window.innerHeight - 1) {
    bottom = Math.max(bottom, rect.bottom - sheet.top);
  }
  const width = rect.width - left - right;
  const height = rect.height - top - bottom;
  if (width < 80 || height < (bar ? 44 : 80)) return undefined;
  const point = { x: left + width / 2, y: top + height / 2 };
  return inSight(map, point) ? point : undefined;
}

function kindOf(layer: string): MapItemKind {
  if (layer === EVENT_LAYER) return "event";
  if (layer === SAVED_LAYER) return "saved";
  return POI_LAYERS.includes(layer) ? "poi" : "place";
}

function toItem(map: MapLibreMap, f: MapGeoJSONFeature): MapItem | undefined {
  if (f.geometry.type !== "Point" || occluded(f)) return undefined;
  const kind = kindOf(f.layer.id);
  const p = f.properties ?? {};
  let name: string | undefined;
  let detail: string | undefined;
  if (kind === "event") {
    name = eventTitle({
      title: String(p.title ?? ""),
      description: String(p.description ?? "[]"),
      ...(p.source ? { source: String(p.source) } : {}),
      ...(p.road ? { road: String(p.road) } : {}),
      ...(p.measure ? { measure: String(p.measure) } : {}),
      ...(p.rampOnly ? { rampOnly: true } : {}),
    });
    detail = t("a11yTrafficReport");
  } else if (kind === "saved") {
    name = String(p.name);
    detail = t("saved");
  } else if (kind === "poi") {
    detail = p.kind ? kindLabel(`amenity=${String(p.kind)}`) : undefined;
    name = p.name ? tidyName(String(p.name)) : detail;
  } else {
    name = p.name ? String(p.name) : undefined;
  }
  if (!name) return undefined;
  const lngLat = f.geometry.coordinates as [number, number];
  const point = map.project(lngLat);
  const id = p.id ?? f.id;
  return {
    kind,
    name,
    ...(detail ? { detail } : {}),
    point: { x: point.x, y: point.y },
    lngLat,
    ...(id !== undefined ? { id: String(id) } : {}),
  };
}

/** Not hidden behind a panel, a control or the edge: a sighted user sees it too. */
function inSight(map: MapLibreMap, point: { x: number; y: number }): boolean {
  const rect = map.getCanvas().getBoundingClientRect();
  if (point.x < 0 || point.y < 0 || point.x > rect.width || point.y > rect.height) return false;
  const hit = document.elementFromPoint(rect.left + point.x, rect.top + point.y);
  return hit === map.getCanvas();
}

/**
 * A click at the point opens this item, by the click handlers' own rules (the topmost report;
 * no overlay, then a saved place, then the nearest POI; a town's label without a POI): otherwise its number would
 * open something else than what was heard (a neighbour, an overlay's popup, a pin).
 */
function opens(map: MapLibreMap, item: MapItem, point: { x: number; y: number }): boolean {
  const at: [number, number] = [point.x, point.y];
  const present = (layers: string[]) => layers.filter((l) => map.getLayer(l));
  if (item.kind === "event") {
    const top = map.queryRenderedFeatures(at, { layers: present([EVENT_LAYER]) })[0];
    return top !== undefined && toItem(map, top)?.id === item.id;
  }
  if (map.queryRenderedFeatures(at, { layers: present(OVERLAY_LAYERS) }).length) return false;
  const mine = savedAt(map, point);
  if (item.kind === "saved" || mine) return item.kind === "saved" && mine?.id === item.id;
  const poi = poiAt(map, point);
  // the same one, not another of the same name (bicycle parking) the zoom moved there
  // (by where it is drawn, within 2 px: each tile zoom rounds the coordinates a little)
  if (item.kind === "poi") {
    if (poi?.name !== item.name) return false;
    if (!item.lngLat) return true;
    const [here, there] = [map.project(poi.lngLat), map.project(item.lngLat)];
    return Math.hypot(here.x - there.x, here.y - there.y) < 2;
  }
  const label = map
    .queryRenderedFeatures(at, { layers: present(PLACE_LAYERS) })
    .find((f) => f.properties?.name);
  return !poi && label?.properties?.name === item.name;
}

/** The things drawn in view (traffic reports, places, towns), numbered. */
function collect(map: MapLibreMap): { items: MapItem[]; street?: string; area?: string } {
  const layers = [EVENT_LAYER, SAVED_LAYER, ...POI_LAYERS, ...PLACE_LAYERS].filter((l) =>
    map.getLayer(l),
  );
  const candidates = map
    .queryRenderedFeatures({ layers })
    .flatMap((f) => toItem(map, f) ?? [])
    .filter((item) => inSight(map, item.point));
  // with the centre covered: nearest the canvas centre (Enter is off, the numbers still work)
  const rect = map.getCanvas().getBoundingClientRect();
  const centre = visibleCentre(map) ?? { x: rect.width / 2, y: rect.height / 2 };
  // towns only when there are no places or reports to show (zoomed out)
  const near = candidates.filter((c) => c.kind !== "place");
  const apart = badgesApart(rect.width);
  // its number visible too, not behind a panel or a control the icon peeks out from under
  const badgeInSight = (item: MapItem) => {
    const { box } = badgePlace(item.point, rect.width);
    return inSight(map, { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 });
  };
  const items = pickItems(
    near.length ? near : candidates,
    centre,
    undefined,
    (item) => opens(map, item, item.point) && badgeInSight(item) && apart(item),
  );
  const area = pickItems(
    candidates.filter((c) => c.kind === "place"),
    centre,
    1,
  )[0]?.name;
  // streets and paths, not railways, ferries, runways, platforms or the one-way arrows
  const roads = (map.getStyle()?.layers ?? [])
    .map((l) => l.id)
    .filter((id) => id.startsWith("roads_") && !NOT_STREETS.test(id));
  const r = 10;
  const street = map
    .queryRenderedFeatures(
      [
        [centre.x - r, centre.y - r],
        [centre.x + r, centre.y + r],
      ],
      { layers: roads },
    )
    .find((f) => f.properties?.name)?.properties?.name as string | undefined;
  return { items, ...(street ? { street } : {}), ...(area ? { area } : {}) };
}

/** A click (or right click) on the map at a point of the canvas: the same paths as the mouse. */
function fireAt(map: MapLibreMap, type: "click" | "contextmenu", point: { x: number; y: number }) {
  const rect = map.getCanvas().getBoundingClientRect();
  const original = new MouseEvent(type, {
    clientX: rect.left + point.x,
    clientY: rect.top + point.y,
    button: type === "contextmenu" ? 2 : 0,
  });
  map.fire(new gl.MapMouseEvent(type, map, original));
}

/**
 * After a key "clicked": a popup that opened took focus (MapLibre's focusAfterOpen; the traffic
 * report, the context menu). Closing it goes back to the map. A key that opened nothing leaves
 * nothing behind that would send some later card's focus to the map.
 */
function returnIfPopup(map: MapLibreMap): boolean {
  const focused = document.activeElement;
  const popup = focused?.closest(".maplibregl-popup");
  if (!popup || !map.getContainer().contains(popup)) return false;
  focusReturn.toMap = true;
  return true;
}

/**
 * The map for keyboard and screen reader users: instructions on the canvas, numbered badges on
 * the places and traffic reports in view while the map has keyboard focus (1–9 open them, as a
 * click would), Enter for what's at the centre, the context menu key for its menu, a spoken
 * summary after each move, and "?" for the list of shortcuts.
 */
export function MapKeyboard() {
  const map = useMap();
  const { view, place } = useAppState();
  /** The canvas has keyboard focus: badges and the centre mark show. */
  const [active, setActive] = useState(false);
  const [moving, setMoving] = useState(false);
  const [items, setItems] = useState<MapItem[]>([]);
  const [centre, setCentre] = useState<{ x: number; y: number }>();
  const [announcement, setAnnouncement] = useState("");
  const [help, setHelp] = useState(false);
  const activeRef = useRef(false);
  activeRef.current = active;
  /**
   * When a number key or Enter asked for a card (ms): the card takes focus once it renders.
   * A time, not a flag: a key that opened nothing (Enter on a field when zoomed out) must not
   * make some later card take focus.
   */
  const focusCard = useRef(0);
  const lastView = useRef(view);

  /** The summary after Tab focus, pending: a key's own answer cancels it (it'd talk over it). */
  const describeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const liveRegion = useRef<HTMLDivElement>(null);
  const repeatFrame = useRef(0);
  const announce = useCallback((text: string) => {
    clearTimeout(describeTimer.current);
    cancelAnimationFrame(repeatFrame.current);
    // A changed list belongs in the same render as its badges. Only a repeat needs a gap:
    // the same words again (pressing "i" twice) are only read if the region changes first
    if (liveRegion.current?.textContent !== text) {
      setAnnouncement(text);
      return;
    }
    setAnnouncement("");
    repeatFrame.current = requestAnimationFrame(() => setAnnouncement(text));
  }, []);

  /** The last collection can be ahead of the badges while React is rendering. */
  const latest = useRef<MapItem[]>([]);

  /**
   * Numbers the items in view again. `speak`: announce them (after a move). `changes`: announce
   * them if the numbers changed without a move (a traffic report came or went), so a number
   * never opens something else than what was heard.
   */
  const refresh = useCallback(
    (speak: boolean, changes = false) => {
      if (!map) return;
      const found = collect(map);
      const renumbered = changes && numbering(found.items) !== numbering(latest.current);
      latest.current = found.items;
      setItems(found.items);
      setCentre(visibleCentre(map));
      if (speak || renumbered) announce(describeView({ ...found, zoom: map.getZoom() }));
    },
    [map, announce],
  );

  // instructions and the role: an application, so screen readers hand the keys to the map
  useEffect(() => {
    if (!map) return;
    const canvas = map.getCanvas();
    canvas.setAttribute("role", "application");
    canvas.setAttribute("aria-describedby", INSTRUCTIONS_ID);
    return () => {
      canvas.setAttribute("role", "region");
      canvas.removeAttribute("aria-describedby");
    };
  }, [map]);

  // keyboard focus on the canvas
  useEffect(() => {
    if (!map) return;
    const canvas = map.getCanvas();
    let moved = false;
    const onFocus = () => {
      if (!canvas.matches(":focus-visible")) return;
      void preloadShortcuts();
      setActive(true);
      // badges for the map as it is now (it may have moved by mouse meanwhile), the words
      // after the instructions, which the screen reader reads first
      refresh(false);
      clearTimeout(describeTimer.current);
      // a card about to take focus ("What's here" from the menu): its heading speaks next
      if (Date.now() - focusCard.current < FOCUS_CARD_MS) return;
      describeTimer.current = setTimeout(() => activeRef.current && refresh(true), 400);
    };
    const onBlur = () => {
      clearTimeout(describeTimer.current);
      setActive(false);
    };
    const onMoveStart = () => {
      moved = true;
      setMoving(true);
    };
    const onIdle = () => {
      setMoving(false);
      // reset here too: a move while the map had no keyboard focus (a card's ease, a drag)
      // must not make some later idle read the whole list again
      const speak = moved;
      moved = false;
      if (!activeRef.current) return;
      refresh(speak, true);
    };
    // a mouse or finger anywhere (the map, a search result): none of this, and a card it
    // opens neither takes focus nor closes back to the map
    const onPointer = () => {
      focusReturn.toMap = false;
      focusReturn.search = null;
      focusCard.current = 0;
      setActive(false);
    };
    canvas.addEventListener("focus", onFocus);
    canvas.addEventListener("blur", onBlur);
    document.addEventListener("pointerdown", onPointer, true);
    map.on("movestart", onMoveStart);
    map.on("idle", onIdle);
    // tabbed to while the map was still loading, before this listened
    if (document.activeElement === canvas) onFocus();
    return () => {
      focusReturn.search = null;
      canvas.removeEventListener("focus", onFocus);
      canvas.removeEventListener("blur", onBlur);
      document.removeEventListener("pointerdown", onPointer, true);
      map.off("movestart", onMoveStart);
      map.off("idle", onIdle);
      clearTimeout(describeTimer.current);
      cancelAnimationFrame(repeatFrame.current);
    };
  }, [map, refresh]);

  // Switch the keys to new numbers when React commits the badges and announcement.
  useLayoutEffect(() => {
    if (!map) return;
    const canvas = map.getCanvas();
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!active) {
        // focused by a click, then a key: from now on a keyboard user
        setActive(true);
        refresh(false);
      }
      const digit = /^[1-9]$/.test(e.key) ? Number(e.key) : undefined;
      const centreKey =
        e.key === "Enter" || e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
      const describeKey = e.key === "i" || e.key === "I";
      if (digit !== undefined || centreKey || describeKey) {
        e.preventDefault();
        // a held key: once, not a click (and a reverse geocode) 30 times a second
        if (e.repeat) return;
      }
      if (digit !== undefined) {
        // the numbers as shown and heard, where those things are now (the map may be moving,
        // or have moved without the badges being updated yet: they wait for idle)
        const item = (active ? items : latest.current)[digit - 1];
        const point = item?.lngLat ? map.project(item.lngLat) : item?.point;
        if (!item || !point || !inSight(map, point) || !opens(map, item, point)) {
          // If the target disappeared, let the pending list announce the new numbers.
          if (active && numbering(items) !== numbering(latest.current)) return;
          announce(t("a11yNoNumber", { n: digit }));
          return;
        }
        focusCard.current = item.kind !== "event" ? Date.now() : 0;
        // A number chooses the announced icon, even over a report picked in the list.
        pickedReport.delete(map);
        fireAt(map, "click", point);
        if (returnIfPopup(map)) focusCard.current = 0;
        return;
      }
      if (centreKey) {
        const at = visibleCentre(map);
        if (!at) {
          announce(t("a11yCentreCovered"));
          return;
        }
        if (e.key === "Enter") {
          focusCard.current = Date.now();
          fireAt(map, "click", at);
        } else {
          fireAt(map, "contextmenu", at);
        }
        // a popup opened (a report at the centre, the menu): no card to wait for
        if (returnIfPopup(map)) focusCard.current = 0;
        return;
      }
      if (describeKey) {
        refresh(true);
        return;
      }
      // only while the map has focus (WCAG 2.1.4: single character shortcuts would otherwise
      // fire on every button a speech input user talks to)
      if (e.key === "?") {
        e.preventDefault();
        setHelp(true);
      } else if (e.key === "/") {
        const field = document.querySelector<HTMLInputElement>(
          ".search-bar input, .panel input, .panel select",
        );
        if (!field) return;
        e.preventDefault();
        field.focus();
        // In Directions / goes to a waypoint, which handles Escape itself.
        if (document.activeElement === field && field.matches(".search-bar input")) {
          focusReturn.search = { field, canvas };
        }
      }
    };
    canvas.addEventListener("keydown", onKey);
    return () => canvas.removeEventListener("keydown", onKey);
  }, [map, refresh, announce, active, items]);

  // a card opened from the map by keyboard: focus goes to its heading (it loads lazily)
  // biome-ignore lint/correctness/useExhaustiveDependencies: also when another place replaces the card
  useEffect(() => {
    const was = lastView.current;
    lastView.current = view;
    if (view !== "place" || Date.now() - focusCard.current > FOCUS_CARD_MS) return;
    if (was === "place" && document.activeElement !== map?.getCanvas()) return;
    // The request stays until the heading has focus: a map POI's card is replaced by its
    // search entry a moment later (a new id: this effect starts again), maybe before the
    // lazily loaded card has rendered a heading at all.
    const timer = setInterval(() => {
      // cancelled (a pointer, see onPointer) or too late: nothing more to do
      if (Date.now() - focusCard.current > FOCUS_CARD_MS) {
        clearInterval(timer);
        return;
      }
      // the user went on meanwhile ("/" to the search): the card doesn't take focus from there
      const here = document.activeElement;
      if (here && here !== document.body && here !== map?.getCanvas()) {
        focusCard.current = 0;
        clearInterval(timer);
        return;
      }
      const heading = document.querySelector<HTMLElement>(".place-header h2");
      if (heading) {
        heading.focus({ preventScroll: true });
        focusCard.current = 0;
        // the card did open from the map: closing it goes back there
        focusReturn.toMap = true;
      }
      if (heading) clearInterval(timer);
    }, 50);
    return () => clearInterval(timer);
  }, [view, place?.id, map]);

  // a popup opened by keyboard: Escape closes it (the context menu closes itself, see
  // MapInteractions), and closing it returns focus to the map
  useEffect(() => {
    if (!map) return;
    const container = map.getContainer();
    const backToMap = () => {
      if (!focusReturn.toMap) return;
      focusReturn.toMap = false;
      // after MapLibre removed the popup (and with it the focused button)
      setTimeout(() => {
        if (document.activeElement === document.body) map.getCanvas().focus();
      }, 0);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // the path as dispatched: the context menu has already removed itself (and MapLibre
      // detaches a popup's content from it), so `closest` would find nothing
      const popup = e
        .composedPath()
        .find(
          (n): n is Element => n instanceof Element && n.classList.contains("maplibregl-popup"),
        );
      if (!popup) return;
      e.preventDefault();
      popup.querySelector<HTMLButtonElement>(".maplibregl-popup-close-button")?.click();
      backToMap();
    };
    // its × (a removed element fires no focusout in Chrome: listen for the click itself)
    const onClick = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target?.closest(".maplibregl-popup-close-button")) backToMap();
    };
    // an entry of the menu opened by keyboard, before it acts (capture: "What's here" shows
    // its card at once): the menu is done, and the map has focus again (MapInteractions);
    // "What's here" asks for its card to take focus, as Enter's does, and to close back here
    const onMenuEntry = (e: MouseEvent) => {
      const entry = (e.target as Element | null)?.closest(".context-menu button");
      if (!entry || !focusReturn.toMap) return;
      focusReturn.toMap = false;
      if (entry instanceof HTMLElement && "opensCard" in entry.dataset) {
        focusCard.current = Date.now();
      }
    };
    container.addEventListener("keydown", onKey);
    container.addEventListener("click", onClick);
    container.addEventListener("click", onMenuEntry, true);
    return () => {
      container.removeEventListener("keydown", onKey);
      container.removeEventListener("click", onClick);
      container.removeEventListener("click", onMenuEntry, true);
    };
  }, [map]);

  // on to the search box (Tab or "/"): a card opened from there closes back to the search
  // box, not to the map the first card came from (fields in the card itself don't count)
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      if (e.target instanceof Element && e.target.closest(".search-bar")) focusReturn.toMap = false;
    };
    window.addEventListener("focusin", onFocus);
    return () => window.removeEventListener("focusin", onFocus);
  }, []);

  const rect = map?.getCanvas().getBoundingClientRect();
  const show = active && !moving && rect;
  return (
    <>
      {/* hidden: read as the canvas's description (aria-describedby), not on its own */}
      <p id={INSTRUCTIONS_ID} hidden>
        {t("a11yMapInstructions")}
      </p>
      {/* a polite live region, not role="status": the app's own status messages keep that */}
      <div
        ref={liveRegion}
        aria-live="polite"
        aria-atomic="true"
        className="visually-hidden"
        data-testid="map-announcement"
      >
        {announcement}
      </div>
      {show ? (
        <div className="map-keyboard" aria-hidden="true">
          {centre ? (
            <span
              className="map-crosshair"
              style={{ left: rect.left + centre.x, top: rect.top + centre.y }}
            />
          ) : null}
          {items.map((item, i) => {
            // at the right or top edge: on the other side of the icon, still in view
            const { flipX, flipY } = badgePlace(item.point, rect.width);
            return (
              <span
                key={`${item.kind}:${item.name}:${Math.round(item.point.x)}:${Math.round(item.point.y)}`}
                className={[
                  "map-badge",
                  item.kind === "event" ? "event" : "",
                  flipX ? "flip-x" : "",
                  flipY ? "flip-y" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={{ left: rect.left + item.point.x, top: rect.top + item.point.y }}
              >
                {i + 1}
              </span>
            );
          })}
        </div>
      ) : null}
      {help ? <ShortcutsDialog onClose={() => setHelp(false)} /> : null}
    </>
  );
}
