/**
 * The map for keyboard and screen reader users (docs/accessibility.md): what is drawn on the
 * canvas, as a short numbered list. Pure functions; MapKeyboard.tsx reads the features from the
 * map and shows/announces the result.
 */
import { t } from "../lib/i18n.ts";

/** Number keys 1–9 open them: no more than that at a time (Google Maps and MapML do the same). */
export const MAX_ITEMS = 9;
/** Closer than this they're drawn on top of each other: one click target. */
const OVERLAP_PX = 8;

export type MapItemKind = "event" | "poi" | "place";

/** Something drawn on the map that a click would open. */
export interface MapItem {
  kind: MapItemKind;
  /** What a screen reader says: the name, or the kind for nameless ones. */
  name: string;
  /** The kind of place ("Café"), when the name doesn't say it already. */
  detail?: string;
  /** Where it is drawn, in CSS pixels of the map container: a click there opens it. */
  point: { x: number; y: number };
}

/**
 * The ones to number: nearest to the centre first (where the user is looking, MapML's order
 * too), traffic reports before places at about the same distance (they are what changes), each
 * name once (a long street name or a chain drawn twice at the edge of a tile), and one of things
 * drawn on top of each other: a click there opens only the topmost (the candidates come
 * topmost first, the sort keeps that order).
 */
export function pickItems(
  candidates: readonly MapItem[],
  centre: { x: number; y: number },
  max = MAX_ITEMS,
): MapItem[] {
  const rank = (item: MapItem) =>
    Math.hypot(item.point.x - centre.x, item.point.y - centre.y) + (item.kind === "event" ? 0 : 24);
  const sorted = [...candidates].sort((a, b) => rank(a) - rank(b));
  const picked: MapItem[] = [];
  for (const item of sorted) {
    if (picked.length >= max) break;
    const twin = picked.find((p) => {
      const apart = Math.hypot(p.point.x - item.point.x, p.point.y - item.point.y);
      return apart < OVERLAP_PX || (p.name === item.name && p.kind === item.kind && apart < 120);
    });
    if (!twin) picked.push(item);
  }
  return picked;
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
      : `${view.items.length === 1 ? t("a11yOneShown") : t("a11yShown", { n: view.items.length })} ${view.items
          .map((item, i) => `${i + 1}: ${itemLabel(item)}`)
          .join("; ")}.`,
  ];
  return parts.filter(Boolean).join(" ");
}

/** Typing into a field, a select or an editable element: single-key shortcuts don't apply. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return !!target.closest("input, textarea, select, [contenteditable=''], [contenteditable=true]");
}

/**
 * Set when a card or popup was opened from the map by keyboard: when it closes, focus goes back
 * to the map (not to the search box), so the user continues where they were.
 */
export const focusReturn = { toMap: false };
