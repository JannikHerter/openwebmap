/**
 * The map for keyboard and screen reader users (docs/accessibility.md): what is drawn on the
 * canvas, as a short numbered list. Pure functions; MapKeyboard.tsx reads the features from the
 * map and shows/announces the result.
 */
import { t, tn } from "../lib/i18n.ts";

/** Number keys 1–9 open them: no more than that at a time (Google Maps and MapML do the same). */
export const MAX_ITEMS = 9;
/** Closer than this they're drawn on top of each other: one click target. */
const OVERLAP_PX = 8;

export type MapItemKind = "event" | "saved" | "poi" | "place";

/** Something drawn on the map that a click would open. */
export interface MapItem {
  kind: MapItemKind;
  /** What a screen reader says: the name, or the kind for nameless ones. */
  name: string;
  /** The kind of place ("Café"), when the name doesn't say it already. */
  detail?: string;
  /** Where it is drawn, in CSS pixels of the map container: a click there opens it. */
  point: { x: number; y: number };
  /** Where it is on the map: a number key finds it there, also after the map has moved. */
  lngLat?: [number, number];
  /** The feature's id: a different report with the same title is a different item. */
  id?: string;
}

const apart = (a: MapItem, b: MapItem) => Math.hypot(a.point.x - b.point.x, a.point.y - b.point.y);

/**
 * The ones to number: of things drawn on top of each other only the topmost (a click there
 * opens only that one; the candidates come topmost first, as `queryRenderedFeatures` returns
 * them), then nearest to the centre first (where the user is looking, MapML's order too),
 * traffic reports before places at about the same distance (they are what changes), each name
 * once (a long street name or a chain drawn twice at the edge of a tile).
 */
export function pickItems(
  candidates: readonly MapItem[],
  centre: { x: number; y: number },
  max = MAX_ITEMS,
  /** Whether a click at its point really opens it (asked only for those about to be numbered). */
  opens: (item: MapItem) => boolean = () => true,
): MapItem[] {
  const clickable = candidates.filter(
    (item, i) => !candidates.slice(0, i).some((above) => apart(above, item) < OVERLAP_PX),
  );
  const rank = (item: MapItem) =>
    Math.hypot(item.point.x - centre.x, item.point.y - centre.y) + (item.kind === "event" ? 0 : 24);
  const sorted = clickable.sort((a, b) => rank(a) - rank(b));
  const picked: MapItem[] = [];
  for (const item of sorted) {
    if (picked.length >= max) break;
    const twin = picked.find(
      (p) => p.name === item.name && p.kind === item.kind && apart(p, item) < 120,
    );
    if (!twin && opens(item)) picked.push(item);
  }
  return picked;
}

/** A number's badge: 22 px, up and right of the icon, flipped at the right or top edge. */
const BADGE_PX = 22;
const BADGE_GAP = 4;
const EDGE_PX = 32;

export interface BadgePlace {
  flipX: boolean;
  flipY: boolean;
  /** Where it is drawn, in the map's CSS pixels. */
  box: { left: number; top: number; right: number; bottom: number };
}

export function badgePlace(point: { x: number; y: number }, mapWidth: number): BadgePlace {
  const flipX = point.x > mapWidth - EDGE_PX;
  const flipY = point.y < EDGE_PX;
  const left = flipX ? point.x - BADGE_GAP - BADGE_PX : point.x + BADGE_GAP;
  const top = flipY ? point.y + BADGE_GAP : point.y - BADGE_GAP - BADGE_PX;
  return { flipX, flipY, box: { left, top, right: left + BADGE_PX, bottom: top + BADGE_PX } };
}

/**
 * For pickItems: true while the item's badge doesn't cover one already placed (it is then
 * placed). Two badges on top of each other would hide a number.
 */
export function badgesApart(mapWidth: number): (item: MapItem) => boolean {
  const placed: BadgePlace["box"][] = [];
  return (item) => {
    const box = badgePlace(item.point, mapWidth).box;
    const covers = placed.some(
      (b) => box.left < b.right && b.left < box.right && box.top < b.bottom && b.top < box.bottom,
    );
    if (!covers) placed.push(box);
    return !covers;
  };
}

/** What the numbers stand for: when it changes without a move, the new numbers are announced. */
export function numbering(items: readonly MapItem[]): string {
  return items.map((i) => `${i.kind}:${i.id ?? ""}:${i.name}`).join("|");
}

/** "Café Einstein, café" — the kind only when the name doesn't say it. */
export function itemLabel(item: MapItem): string {
  if (!item.detail || item.name.toLowerCase().includes(item.detail.toLowerCase())) return item.name;
  return `${item.name}, ${item.detail}`;
}

/**
 * What a screen reader says after the map stopped moving (Azure Maps' advice: once at the end,
 * not during the move): where the centre is, the zoom, and the numbered things in view.
 */
export function describeView(view: {
  /** Street (or other named way) under the centre. */
  street?: string | undefined;
  /** Town or district shown nearest the centre. */
  area?: string | undefined;
  zoom: number;
  items: readonly MapItem[];
}): string {
  const where = [view.street, view.area].filter(Boolean).join(", ");
  const parts = [
    where ? t("a11yCentre", { where }) : "",
    t("a11yZoom", { zoom: Math.round(view.zoom) }),
    view.items.length === 0
      ? t("a11yNothingShown")
      : `${tn("a11yShown", view.items.length)} ${view.items
          .map((item, i) => `${i + 1}: ${itemLabel(item)}`)
          .join("; ")}.`,
  ];
  return parts.filter(Boolean).join(" ");
}

/**
 * Set when a card or popup was opened from the map by keyboard: when it closes, focus goes back
 * to the map (not to the search box), so the user continues where they were.
 */
export const focusReturn = {
  toMap: false,
  /** Only Escape in the search field reached with / returns to this canvas. */
  search: null as { field: HTMLInputElement; canvas: HTMLCanvasElement } | null,
};
