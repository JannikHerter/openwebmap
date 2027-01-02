import type { Map as MapLibreMap, PaddingOptions, Popup } from "maplibre-gl";
import { direction } from "../lib/i18n.ts";
import { isMobile, mapPadding, sideBySideNavigation } from "../ui/layout.ts";

/** Room a popup keeps from the map's edges, in px. */
const MARGIN = 8;
/** MapLibre's popup tip (its 10 px border), between the point and the popup. */
const TIP = 10;
/** The usual minimum height outside guidance. */
const MIN_ROOM = 120;
/** Two lines of a traffic report, their gap and the popup padding. */
const REPORT_ROOM = 68;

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
  let panel: DOMRect | undefined;
  let sidebar: boolean;
  let banner: boolean;
  let appliedTop: number | undefined;
  const fit = () => {
    const content = popup.getElement()?.querySelector<HTMLElement>(".maplibregl-popup-content");
    if (!content) return;
    const { x, y } = map.project(popup.getLngLat());
    const height = map.getContainer().clientHeight;
    const bottom = height - (padding.bottom ?? MARGIN);
    const roomAt = (top: number) =>
      Math.max(Math.min(y - TIP, bottom) - top, bottom - Math.max(y + TIP, top));
    // When neither side of the point has even two lines between the turn and the
    // trip controls, use the space alongside the turn. Mark the road at the tap.
    const side = sidebar ? panel : undefined;
    const beside = side && (direction === "ltr" ? x > side.right : x < side.left);
    const across = banner && side && !beside && roomAt(side.bottom + MARGIN) < REPORT_ROOM;
    const edge = beside || across ? side : undefined;
    const leftEdge = direction === "ltr" ? edge?.right : undefined;
    const rightEdge = direction === "rtl" ? edge?.left : undefined;
    const panelBottom = panel && !edge ? panel.bottom : 0;
    const top = Math.max(padding.top ?? MARGIN, panelBottom + MARGIN);
    // Back or a longer instruction can bring the panel over the point itself.
    let dy = panelBottom && y >= 0 ? Math.max(0, Math.round(top - y - TIP)) : 0;
    // The gap alongside the turn can be narrower than a full report.
    const width = (rightEdge ?? map.getContainer().clientWidth) - (leftEdge ?? 0);
    content.style.maxWidth = banner && edge ? `${width - 2 * MARGIN}px` : "";
    const room = Math.floor(
      banner
        ? Math.max(REPORT_ROOM, roomAt(top))
        : Math.max(MIN_ROOM, y - top - TIP, bottom - y - dy - TIP),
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
    const [shiftX, shiftY] = content.style.translate.split(" ");
    const shift = Number.parseFloat(shiftX ?? "") || 0;
    // A point can be lower than the controls opposite it. On narrow phones
    // the report may also have to overlap its own tip to fit two lines.
    if (banner && y >= 0 && y < height) {
      const previousY = Number.parseFloat(shiftY ?? "") || 0;
      dy = Math.round(
        Math.max(top - box.top + previousY, Math.min(0, bottom - box.bottom + previousY)),
      );
    }
    popup.getElement().toggleAttribute("data-mark-road", !!across || (banner && dy !== 0));
    const left = box.left - shift;
    const right = box.right - shift;
    const start = leftEdge ?? bounds.left;
    const end = rightEdge ?? bounds.right;
    const dx = Math.round(Math.max(start + MARGIN - left, Math.min(0, end - MARGIN - right)));
    content.style.translate = dx || dy ? `${dx}px ${dy}px` : "";
  };
  const measure = () => {
    padding = mapPadding(MARGIN);
    const mobile = isMobile();
    const turn =
      popup.getElement().querySelector(".traffic-popup") && document.querySelector(".nav-banner");
    banner = !!turn;
    // The scrolling body extends past the cards on desktop and intercepts clicks there.
    panel = (
      turn ?? document.querySelector(mobile ? ".home-panel" : ".home-panel .panel-body")
    )?.getBoundingClientRect();
    sidebar = !mobile || (banner && sideBySideNavigation());
    if (turn) {
      // Guidance replaces the search bar. Leave room above the trip controls.
      const trip = document.querySelector(".nav-footer")?.getBoundingClientRect();
      const speed = document.querySelector(".nav-speed")?.getBoundingClientRect();
      padding.top = MARGIN;
      if (trip)
        padding.bottom =
          map.getContainer().clientHeight - Math.min(trip.top, speed?.top ?? trip.top) + MARGIN;
    }
    // On phones and around panels use vertical anchors: fit() takes care of both side
    // edges, even when neither of MapLibre's left and right anchors would fit.
    if (mobile || panel) padding.left = padding.right = -map.getContainer().clientWidth;
    appliedTop = undefined;
    fit();
  };
  popup.on("open", () => {
    const container = popup.getElement();
    const observePanels = () => {
      // The speed display can arrive with the first GPS fix.
      const nav = document.querySelector(".navigation");
      if (nav) observer?.observe(nav, { childList: true });
      for (const overlay of document.querySelectorAll(
        ".panel, .nav-banner, .nav-footer, .nav-speed",
      ))
        resize?.observe(overlay);
    };
    // MapLibre moves the popup by its transform (on every map move, on setLngLat), and a
    // report that loads makes it wider
    observer = new MutationObserver((changes) => {
      if (changes.some((change) => change.type === "childList")) observePanels();
      fit();
    });
    observer.observe(container, { attributes: true, attributeFilter: ["style", "class"] });
    // The next turn or a weather update on Home can change the panel height.
    resize = new ResizeObserver((entries) => {
      if (entries.some((entry) => entry.target !== container)) measure();
      else fit();
    });
    resize.observe(container);
    resize.observe(map.getContainer());
    // A report opened in Directions survives Start. Guidance mounts beside the map
    // after its code loads, possibly after the Directions panel has gone.
    const app = map.getContainer().parentElement;
    if (app && container.querySelector(".traffic-popup"))
      observer.observe(app, { childList: true });
    observePanels();
    measure();
  });
  popup.on("close", () => {
    observer?.disconnect();
    resize?.disconnect();
  });
}
