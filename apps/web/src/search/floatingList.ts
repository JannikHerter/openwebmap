/**
 * Where a field's results list goes when it floats over the page (`position: fixed`) instead
 * of inside its panel: a panel that scrolls would cut it off at its bottom edge (the
 * directions fields, whose panel is only as tall as its content).
 *
 * Below the field if it fits there, else on the side with more room (above on the phone's
 * bottom sheet, where the field sits low); never taller than that room.
 */

/** Between the field and the list. */
export const LIST_GAP = 6;
/** Kept free between the list and the window's edge. */
export const LIST_MARGIN = 12;
/** The tallest the list gets, as in the CSS: min(60vh, 440px). */
export const listCap = (viewportHeight: number): number => Math.min(0.6 * viewportHeight, 440);

export interface FieldBox {
  top: number;
  bottom: number;
}

export type ListPlacement =
  | { side: "below"; top: number; maxHeight: number }
  | { side: "above"; bottom: number; maxHeight: number };

/**
 * `contentHeight`: how tall the list would be with no limit; `viewportHeight`: the window's
 * height (the one `position: fixed` measures from).
 */
export function placeList(
  field: FieldBox,
  contentHeight: number,
  viewportHeight: number,
): ListPlacement {
  const cap = listCap(viewportHeight);
  const below = viewportHeight - field.bottom - LIST_GAP - LIST_MARGIN;
  const above = field.top - LIST_GAP - LIST_MARGIN;
  const wanted = Math.min(contentHeight, cap);
  if (below >= wanted || below >= above)
    return {
      side: "below",
      top: field.bottom + LIST_GAP,
      maxHeight: Math.max(0, Math.min(cap, below)),
    };
  return {
    side: "above",
    bottom: viewportHeight - field.top + LIST_GAP,
    maxHeight: Math.max(0, Math.min(cap, above)),
  };
}
