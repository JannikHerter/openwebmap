import { type MouseEvent, type PointerEvent, useRef } from "react";

/** A finger that moves less than this (px) on the handle taps it, more drags it. */
const TAP_SLOP = 8;
/** How far (px) a drag must go to open or close the sheet; less springs back. */
const SWIPE_DISTANCE = 40;

/**
 * The sheet's state after the handle was dragged `dy` px (positive: down) and let go:
 * down closes an open sheet, up opens a closed one, a short drag changes nothing.
 */
export function swipedExpanded(expanded: boolean, dy: number): boolean {
  if (expanded && dy >= SWIPE_DISTANCE) return false;
  if (!expanded && dy <= -SWIPE_DISTANCE) return true;
  return expanded;
}

/**
 * Handlers for the mobile bottom sheet's handle: a tap toggles the sheet, a swipe down
 * closes it and a swipe up opens it. While an open sheet is dragged down it follows the
 * finger. It moves by its `bottom`, not a transform: a transform would make the sheet the
 * containing block of the search bar and chips (`position: fixed` at the top of the screen
 * on mobile) and drag them along. The handle needs `touch-action: none` (styles.css), or the
 * browser takes the swipe for scrolling and cancels the pointer.
 */
export function useSheetSwipe(expanded: boolean, setExpanded: (expanded: boolean) => void) {
  const drag = useRef<{ id: number; startY: number; dy: number; sheet: HTMLElement | null }>(null);
  /** The last pointer dragged: the click the browser may fire after it is not a tap. */
  const dragged = useRef(false);

  const end = (e: PointerEvent<HTMLElement>, apply: boolean) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.sheet) d.sheet.style.bottom = "";
    if (!apply || !dragged.current) return;
    const next = swipedExpanded(expanded, d.dy);
    if (next !== expanded) setExpanded(next);
  };

  return {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = {
        id: e.pointerId,
        startY: e.clientY,
        dy: 0,
        sheet: e.currentTarget.closest<HTMLElement>(".panel"),
      };
      dragged.current = false;
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      d.dy = e.clientY - d.startY;
      if (Math.abs(d.dy) > TAP_SLOP) dragged.current = true;
      // an open sheet follows the finger down (up there is nothing more to show)
      if (dragged.current && expanded && d.sheet) d.sheet.style.bottom = `${-Math.max(0, d.dy)}px`;
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      end(e, true);
    },
    onPointerCancel(e: PointerEvent<HTMLElement>) {
      end(e, false);
    },
    onClick(e: MouseEvent<HTMLElement>) {
      // detail 0: Enter or Space, always a toggle
      if (e.detail !== 0 && dragged.current) {
        dragged.current = false;
        return;
      }
      setExpanded(!expanded);
    },
  };
}
