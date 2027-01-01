import type { Map as MapLibreMap, PaddingOptions, Popup } from "maplibre-gl";
import { direction } from "../lib/i18n.ts";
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
  let padding: PaddingOptions;
  let home: DOMRect | undefined;
  let mobile: boolean;
  let appliedTop: number | undefined;
  const fit = () => {
    const content = popup.getElement()?.querySelector<HTMLElement>(".maplibregl-popup-content");
    if (!content) return;
    const { x, y } = map.project(popup.getLngLat());
    // Home takes space above the point unless it's beside the sidebar. Only the edge
    // facing the map counts: panning past the other edge still leaves the box below Home.
    const leftEdge =
      home && !mobile && direction === "ltr" && x > home.right ? home.right : undefined;
    const rightEdge =
      home && !mobile && direction === "rtl" && x < home.left ? home.left : undefined;
    const homeBottom = home && leftEdge === undefined && rightEdge === undefined ? home.bottom : 0;
    const top = Math.max(padding.top ?? MARGIN, homeBottom + MARGIN);
    // Back can bring Home over the point itself. Start the box below the panel in that case.
    const dy = homeBottom && y >= 0 ? Math.max(0, Math.round(top - y - TIP)) : 0;
    const height = map.getContainer().clientHeight;
    const room = Math.floor(
      Math.max(MIN_ROOM, y - top - TIP, height - (padding.bottom ?? MARGIN) - y - dy - TIP),
    );
    if (content.style.getPropertyValue("--popup-room") !== `${room}px`)
      content.style.setProperty("--popup-room", `${room}px`);
    // Let MapLibre choose its anchor with the new height. setPadding itself moves the
    // popup, so don't repeat it in response to that move.
    if (top !== appliedTop) {
      appliedTop = top;
      popup.setPadding({ ...padding, top });
    }
    const bounds = map.getContainer().getBoundingClientRect();
    const box = content.getBoundingClientRect();
    // where MapLibre put it, without the last shift. Read from the element, not remembered:
    // MapLibre keeps the content element when the popup closes, and the next popup it opens
    // in it still has the shift of the last one until a fit replaces it.
    const shift = Number.parseFloat(content.style.translate) || 0;
    const left = box.left - shift;
    const right = box.right - shift;
    const start = leftEdge ?? bounds.left;
    const end = rightEdge ?? bounds.right;
    const dx = Math.round(Math.max(start + MARGIN - left, Math.min(0, end - MARGIN - right)));
    content.style.translate = dx || dy ? `${dx}px ${dy}px` : "";
  };
  const measure = () => {
    padding = mapPadding(MARGIN);
    mobile = isMobile();
    // The scrolling body extends past the cards on desktop and intercepts clicks there.
    home = document
      .querySelector(mobile ? ".home-panel" : ".home-panel .panel-body")
      ?.getBoundingClientRect();
    // On phones and around Home use vertical anchors: fit() takes care of both side
    // edges, even when neither of MapLibre's left and right anchors would fit.
    if (mobile || home) padding.left = padding.right = -map.getContainer().clientWidth;
    appliedTop = undefined;
    fit();
  };
  popup.on("open", () => {
    const container = popup.getElement();
    // MapLibre moves the popup by its transform (on every map move, on setLngLat), and a
    // report that loads makes it wider
    observer = new MutationObserver(fit);
    observer.observe(container, { attributes: true, attributeFilter: ["style", "class"] });
    // The weather and traffic on Home can arrive after the popup has opened.
    resize = new ResizeObserver((entries) => {
      if (entries.some((entry) => entry.target !== container)) measure();
      else fit();
    });
    resize.observe(container);
    resize.observe(map.getContainer());
    const panel = document.querySelector(".panel");
    if (panel) resize.observe(panel);
    measure();
  });
  popup.on("close", () => {
    observer?.disconnect();
    resize?.disconnect();
  });
}
