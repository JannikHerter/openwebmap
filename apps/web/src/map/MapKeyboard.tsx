import type { MapGeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { kindLabel } from "../place/osmLabels.ts";
import { tidyName } from "../search/photon.ts";
import { useAppState } from "../state.tsx";
import { eventTitle } from "../traffic/labels.ts";
import { isMobile, mapPadding } from "../ui/layout.ts";
import { ShortcutsDialog } from "../ui/ShortcutsDialog.tsx";
import { gl } from "./gl.ts";
import { useMap } from "./MapView.tsx";
import {
  describeView,
  focusReturn,
  isTyping,
  type MapItem,
  type MapItemKind,
  pickItems,
} from "./mapA11y.ts";

const INSTRUCTIONS_ID = "owm-map-instructions";
/** How long after a key a card that opens takes focus (it loads lazily, on a slow phone too). */
const FOCUS_CARD_MS = 5000;
const EVENT_LAYER = "owm-events-icon";
const POI_LAYER = "pois";
const PLACE_LAYERS = ["places_subplace", "places_locality", "places_region", "places_country"];
const NOT_STREETS = /label|casing|shield|oneway|rail|ferry|runway|taxiway|platform|pier/;

/**
 * The middle of the part of the map no panel covers: where Enter "clicks". None when panels
 * cover (almost) all of it: a click there would land on a spot nobody can see.
 */
function visibleCentre(map: MapLibreMap): { x: number; y: number } | undefined {
  const canvas = map.getCanvas();
  const rect = canvas.getBoundingClientRect();
  const pad = mapPadding(0);
  const left = Math.max(0, (pad.left ?? 0) - rect.left);
  const top = Math.max(0, (pad.top ?? 0) - rect.top);
  const right = Math.max(0, pad.right ?? 0);
  let bottom = Math.max(0, pad.bottom ?? 0);
  // mapPadding keeps the sheet's usual height while a Trip tools card makes it taller for a
  // while (so the route doesn't jump): here the sheet as it is now
  const sheet = document.querySelector(".panel")?.getBoundingClientRect();
  if (isMobile() && sheet && sheet.height > 0 && sheet.top > rect.top + rect.height / 3) {
    bottom = Math.max(bottom, rect.bottom - sheet.top);
  }
  const width = rect.width - left - right;
  const height = rect.height - top - bottom;
  if (width < 80 || height < 80) return undefined;
  const point = { x: left + width / 2, y: top + height / 2 };
  return inSight(map, point) ? point : undefined;
}

/** What keys the numbers to: when it changes without a move, the new numbers are announced. */
const numbering = (items: readonly MapItem[]) => items.map((i) => `${i.kind}:${i.name}`).join("|");

function kindOf(layer: string): MapItemKind {
  return layer === EVENT_LAYER ? "event" : layer === POI_LAYER ? "poi" : "place";
}

function toItem(map: MapLibreMap, f: MapGeoJSONFeature): MapItem | undefined {
  if (f.geometry.type !== "Point") return undefined;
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
  } else if (kind === "poi") {
    detail = p.kind ? kindLabel(`amenity=${String(p.kind)}`) : undefined;
    name = p.name ? tidyName(String(p.name)) : detail;
  } else {
    name = p.name ? String(p.name) : undefined;
  }
  if (!name) return undefined;
  const point = map.project(f.geometry.coordinates as [number, number]);
  return { kind, name, ...(detail ? { detail } : {}), point: { x: point.x, y: point.y } };
}

/** Not hidden behind a panel, a control or the edge: a sighted user sees it too. */
function inSight(map: MapLibreMap, point: { x: number; y: number }): boolean {
  const rect = map.getCanvas().getBoundingClientRect();
  if (point.x < 0 || point.y < 0 || point.x > rect.width || point.y > rect.height) return false;
  const hit = document.elementFromPoint(rect.left + point.x, rect.top + point.y);
  return hit === map.getCanvas();
}

/** The things drawn in view (traffic reports, places, towns), numbered. */
function collect(map: MapLibreMap): { items: MapItem[]; street?: string; area?: string } {
  const layers = [EVENT_LAYER, POI_LAYER, ...PLACE_LAYERS].filter((l) => map.getLayer(l));
  const candidates = map
    .queryRenderedFeatures({ layers })
    .flatMap((f) => toItem(map, f) ?? [])
    .filter((item) => inSight(map, item.point));
  // with the centre covered: nearest the canvas centre (Enter is off, the numbers still work)
  const rect = map.getCanvas().getBoundingClientRect();
  const centre = visibleCentre(map) ?? { x: rect.width / 2, y: rect.height / 2 };
  // towns only when there are no places or reports to show (zoomed out)
  const near = candidates.filter((c) => c.kind !== "place");
  const items = pickItems(near.length ? near : candidates, centre);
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

  const announce = useCallback((text: string) => {
    // the same words again (pressing "i" twice) are only read if the region changes first
    setAnnouncement("");
    requestAnimationFrame(() => setAnnouncement(text));
  }, []);

  /** The numbered items as shown and announced: what a number key opens. */
  const shown = useRef<MapItem[]>([]);

  /**
   * Numbers the items in view again. `speak`: announce them (after a move). `changes`: announce
   * them if the numbers changed without a move (a traffic report came or went), so a number
   * never opens something else than what was heard.
   */
  const refresh = useCallback(
    (speak: boolean, changes = false) => {
      if (!map) return;
      const found = collect(map);
      const renumbered = changes && numbering(found.items) !== numbering(shown.current);
      shown.current = found.items;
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
      setActive(true);
      // after the instructions, which the screen reader reads first
      setTimeout(() => activeRef.current && refresh(true), 400);
    };
    const onBlur = () => setActive(false);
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
    const onPointer = () => {
      // a mouse user: none of this
      focusReturn.toMap = false;
      setActive(false);
    };
    canvas.addEventListener("focus", onFocus);
    canvas.addEventListener("blur", onBlur);
    canvas.addEventListener("pointerdown", onPointer);
    map.on("movestart", onMoveStart);
    map.on("idle", onIdle);
    return () => {
      canvas.removeEventListener("focus", onFocus);
      canvas.removeEventListener("blur", onBlur);
      canvas.removeEventListener("pointerdown", onPointer);
      map.off("movestart", onMoveStart);
      map.off("idle", onIdle);
    };
  }, [map, refresh]);

  // keys on the canvas (MapLibre handles arrows and +/−)
  useEffect(() => {
    if (!map) return;
    const canvas = map.getCanvas();
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!activeRef.current) {
        // focused by a click, then a key: from now on a keyboard user
        setActive(true);
        refresh(false);
      }
      const digit = /^[1-9]$/.test(e.key) ? Number(e.key) : undefined;
      const centreKey =
        e.key === "Enter" || e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
      if (digit !== undefined || centreKey) {
        e.preventDefault();
        // a held key: once, not a click (and a reverse geocode) 30 times a second
        if (e.repeat) return;
      }
      if (digit !== undefined) {
        // the numbers as shown and heard; mid-move (badges hidden) where things are now
        const list = map.isMoving() ? collect(map).items : shown.current;
        const item = list[digit - 1];
        if (!item) {
          announce(t("a11yNoNumber", { n: digit }));
          return;
        }
        focusReturn.toMap = true;
        focusCard.current = item.kind !== "event" ? Date.now() : 0;
        fireAt(map, "click", item.point);
        return;
      }
      if (centreKey) {
        const at = visibleCentre(map);
        if (!at) {
          announce(t("a11yCentreCovered"));
          return;
        }
        focusReturn.toMap = true;
        if (e.key === "Enter") {
          focusCard.current = Date.now();
          fireAt(map, "click", at);
        } else {
          fireAt(map, "contextmenu", at);
        }
        return;
      }
      if (e.key === "i" || e.key === "I") {
        e.preventDefault();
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
      }
    };
    canvas.addEventListener("keydown", onKey);
    return () => canvas.removeEventListener("keydown", onKey);
  }, [map, refresh, announce]);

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
      }
      if (heading || Date.now() - focusCard.current > FOCUS_CARD_MS) clearInterval(timer);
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
      if ((e.target as Element | null)?.closest(".maplibregl-popup-close-button")) backToMap();
    };
    container.addEventListener("keydown", onKey);
    container.addEventListener("click", onClick);
    return () => {
      container.removeEventListener("keydown", onKey);
      container.removeEventListener("click", onClick);
    };
  }, [map]);

  // focus in a field outside the map (Tab or "/" to the search): a card opened from there
  // later closes back to the search box, not to the map an earlier key left from
  useEffect(() => {
    if (!map) return;
    const onFocus = (e: FocusEvent) => {
      if (isTyping(e.target) && !map.getContainer().contains(e.target as Node)) {
        focusReturn.toMap = false;
      }
    };
    window.addEventListener("focusin", onFocus);
    return () => window.removeEventListener("focusin", onFocus);
  }, [map]);

  const rect = map?.getCanvas().getBoundingClientRect();
  const show = active && !moving && rect;
  return (
    <>
      {/* hidden: read as the canvas's description (aria-describedby), not on its own */}
      <p id={INSTRUCTIONS_ID} hidden>
        {t("a11yMapInstructions")}
      </p>
      <div role="status" className="visually-hidden" data-testid="map-announcement">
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
          {items.map((item, i) => (
            <span
              key={`${item.kind}:${item.name}:${Math.round(item.point.x)}:${Math.round(item.point.y)}`}
              className={`map-badge${item.kind === "event" ? " event" : ""}`}
              style={{ left: rect.left + item.point.x, top: rect.top + item.point.y }}
            >
              {i + 1}
            </span>
          ))}
        </div>
      ) : null}
      {help ? <ShortcutsDialog onClose={() => setHelp(false)} /> : null}
    </>
  );
}
