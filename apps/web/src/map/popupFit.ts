import type { Map as MapLibreMap, PaddingOptions, Popup } from "maplibre-gl";
import { isMobile, mapPadding } from "../ui/layout.ts";

/** Room a popup keeps from the map's edges, in px. */
const MARGIN = 8;
/** MapLibre's popup tip (its 10 px border), between the point and the popup. */
const TIP = 10;
/** The least height a popup's `--popup-room` gives it. */
const MIN_ROOM = 120;

/** A popup's `maxWidth`: `px`, or less on a screen narrower than that (with the margins). */
export const popupMaxWidth = (px: number) => `min(${px}px, calc(100% - ${2 * MARGIN}px))`;

/**
 * Keeps an info popup on screen. MapLibre only picks one of its nine anchors (popup.ts): a popup
 * wider than half the map runs off the left or right edge, × included, on a phone a popup of
 * 300 px already does. Its box is moved sideways back onto the map, the tip stays at the
 * point. And the anchor is picked with the room the search bar and the bottom sheet leave
 * (`mapPadding`), so a popup near the top opens below the point instead of under the search bar
 * when there's room for it there. A popup taller than that room gets the room of the roomier
 * side as `--popup-room` (px) for its scrolling part (styles.css, .traffic-popup, .route-popup).
 */
export function keepPopupInView(popup: Popup, map: MapLibreMap): void {
  let observer: MutationObserver | undefined;
  let resize: ResizeObserver | undefined;
  let padding: Required<PaddingOptions> = { top: 0, bottom: 0, left: 0, right: 0 };
  const fit = () => {
    const content = popup.getElement()?.querySelector<HTMLElement>(".maplibregl-popup-content");
    if (!content) return;
    // the room on the roomier side of the point: MapLibre then picks a side it fits on
    const y = map.project(popup.getLngLat()).y;
    const height = map.getContainer().clientHeight;
    const room = Math.floor(
      Math.max(MIN_ROOM, y - padding.top - TIP, height - padding.bottom - y - TIP),
    );
    if (content.style.getPropertyValue("--popup-room") !== `${room}px`)
      content.style.setProperty("--popup-room", `${room}px`);
    const bounds = map.getContainer().getBoundingClientRect();
    const box = content.getBoundingClientRect();
    // where MapLibre put it, without the last shift. Read from the element, not remembered:
    // MapLibre keeps the content element when the popup closes, and the next popup it opens
    // in it still has the shift of the last one until a fit replaces it.
    const shift = Number.parseFloat(content.style.translate) || 0;
    const left = box.left - shift;
    const right = box.right - shift;
    let dx = 0;
    if (right > bounds.right - MARGIN) dx = bounds.right - MARGIN - right;
    if (left + dx < bounds.left + MARGIN) dx = bounds.left + MARGIN - left;
    dx = Math.round(dx);
    if (dx === shift) return;
    content.style.translate = dx ? `${dx}px 0` : "";
  };
  popup.on("open", () => {
    const container = popup.getElement();
    const around = mapPadding(MARGIN);
    padding = {
      top: around.top ?? MARGIN,
      bottom: around.bottom ?? MARGIN,
      left: around.left ?? MARGIN,
      right: around.right ?? MARGIN,
    };
    // On phones always above or below the point, never beside it: a popup there is about as
    // wide as the map, MapLibre would put it beside the point (anchor "left"/"right", centred on
    // it vertically, under the search bar or past the bottom) for most points, and moving it
    // sideways is fit()'s job. A padding that keeps the point from any side does that.
    const mobile = isMobile();
    const away = -map.getContainer().clientWidth;
    // (places it again)
    popup.setPadding(mobile ? { ...padding, left: away, right: away } : padding);
    // MapLibre moves the popup by its transform (on every map move, on setLngLat), and a
    // report that loads makes it wider
    observer = new MutationObserver(fit);
    observer.observe(container, { attributes: true, attributeFilter: ["style", "class"] });
    resize = new ResizeObserver(fit);
    resize.observe(container);
    fit();
  });
  popup.on("close", () => {
    observer?.disconnect();
    resize?.disconnect();
  });
}
