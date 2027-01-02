import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { isApproximate } from "../place/approximate.ts";
import { useSaved } from "../place/savedStore.ts";
import { PlaceInput } from "../search/PlaceInput.tsx";
import type { Place } from "../search/photon.ts";
import { activeTrack, tripKey, useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { moveItem } from "./order.ts";
import { RideButton } from "./RideButton.tsx";

interface Drag {
  from: number;
  to: number;
  /** How far the pointer moved since the drag began (px). */
  dy: number;
  /** Distance from one row to the next (row height + gap), measured when the drag began. */
  pitch: number;
}

export interface LegLabel {
  destination: string;
  durationFrom?: string;
}

/**
 * Start, stops and destination. Each row has a handle to drag it to another place in the
 * order (mouse, touch or pen); on the keyboard the handle moves its stop with ↑ and ↓.
 */
export function Waypoints({ optimize, legs }: { optimize: React.ReactNode; legs: LegLabel[] }) {
  const state = useAppState();
  const { waypoints, mode, picking, startRequest } = state;
  const dispatch = useDispatch();
  const [saved] = useSaved();
  const [recent] = useStored<Place[]>("recent", []);
  const suggestions = useMemo(() => [...saved, ...recent].slice(0, 6), [saved, recent]);
  const [drag, setDrag] = useState<Drag>();
  const [announcement, setAnnouncement] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const hintId = useId();
  /** The row whose handle was pressed (not dragged): its "move up / down" menu is open. */
  const [menu, setMenu] = useState<number>();
  /** The press on a handle became a drag: the click that follows doesn't open the menu. */
  const dragged = useRef(false);

  /** Opened from the keyboard: the focus goes into the menu (a click leaves it on the handle). */
  const menuByKey = useRef(false);
  /** The handle a click or tap focused: no keyboard focus ring there until a key is pressed. */
  const [pointerGrip, setPointerGrip] = useState<number>();

  // Two empty stops both have value null. A GPS reply still belongs only to the
  // original row, even when another empty stop took its place.
  const [rowVersions, setRowVersions] = useState<number[]>([]);
  const cancelStart = startRequest
    ? () => dispatch({ type: "fillStart", request: startRequest })
    : undefined;
  const invalidateRows = (affected: (index: number) => boolean) => {
    if (affected(0)) cancelStart?.();
    setRowVersions(waypoints.map((_, i) => (rowVersions[i] ?? 0) + Number(affected(i))));
  };

  // the menu closes on a press or the focus going elsewhere, and on Escape (back to its handle)
  useEffect(() => {
    if (menu === undefined) return;
    const grip = list.current?.querySelectorAll<HTMLElement>(".waypoint-grip")[menu];
    const inside = (el: EventTarget | null) =>
      el instanceof Node &&
      (!!list.current?.querySelector(".grip-menu")?.contains(el) || !!grip?.contains(el));
    if (menuByKey.current)
      list.current?.querySelector<HTMLElement>(".grip-menu button:not(:disabled)")?.focus();
    const onDown = (ev: PointerEvent) => {
      if (!inside(ev.target)) setMenu(undefined);
    };
    const onFocus = (ev: FocusEvent) => {
      if (!inside(ev.target)) setMenu(undefined);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !inside(document.activeElement)) return;
      ev.preventDefault();
      ev.stopPropagation();
      setMenu(undefined);
      // a key was pressed: the focus ring shows again
      setPointerGrip(undefined);
      grip?.focus();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("focusin", onFocus);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("focusin", onFocus);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu]);
  /** After a move by keyboard: the handle to focus once the rows are drawn again. */
  const focusAfterMove = useRef<number | undefined>(undefined);

  useEffect(() => {
    const index = focusAfterMove.current;
    if (index === undefined) return;
    focusAfterMove.current = undefined;
    list.current?.querySelectorAll<HTMLElement>(".waypoint-grip")[index]?.focus();
  });

  // The chosen place closes its list and blurs its field. Send the next keystroke to
  // the first empty field as soon as the new stops are drawn. A location fix can arrive
  // after the user has focused another control, in which case leave focus there.
  const advance = useRef(false);
  useLayoutEffect(() => {
    if (!advance.current) return;
    advance.current = false;
    if (document.activeElement !== document.body || waypoints.every(Boolean)) return;
    list.current?.querySelector<HTMLInputElement>(".place-input input:placeholder-shown")?.focus();
  }, [waypoints]);

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= waypoints.length) return false;
    invalidateRows((i) => i >= Math.min(from, to) && i <= Math.max(from, to));
    const order = moveItem([...waypoints.keys()], from, to);
    dispatch({ type: "reorderWaypoints", order, basedOn: tripKey(state) });
    const name =
      waypoints[from]?.name ??
      (from === 0 ? t("from") : from === waypoints.length - 1 ? t("to") : t("via"));
    setAnnouncement(t("stopMoved", { name, n: to + 1, total: waypoints.length }));
    return true;
  };

  const startDrag = (e: React.PointerEvent<HTMLButtonElement>, index: number) => {
    if (e.button !== 0) return;
    const rows = list.current?.querySelectorAll<HTMLElement>(".waypoint");
    const first = rows?.[0];
    const second = rows?.[1];
    if (!first || !second) return;
    e.preventDefault();
    dragged.current = false;
    const pitch = second.getBoundingClientRect().top - first.getBoundingClientRect().top;
    const startY = e.clientY;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const scroller = scrollParent(handle);
    const startScroll = scroller?.scrollTop ?? 0;
    let pointerY = startY;
    let frame = 0;
    let current: Drag = { from: index, to: index, dy: 0, pitch };
    // the row stays within the list: from the first place to the last
    const minDy = -index * pitch;
    const maxDy = (waypoints.length - 1 - index) * pitch;
    const update = () => {
      const scrolled = (scroller?.scrollTop ?? 0) - startScroll;
      const dy = Math.max(minDy, Math.min(maxDy, pointerY - startY + scrolled));
      current = { ...current, dy, to: index + Math.round(dy / pitch) };
      setDrag(current);
    };
    // near the top or bottom of the scrolling panel the panel scrolls on (long trips, phones)
    const autoScroll = () => {
      frame = 0;
      if (!scroller) return;
      const box = scroller.getBoundingClientRect();
      const top = Math.max(box.top, 0) + 48;
      const bottom = Math.min(box.bottom, window.innerHeight) - 48;
      const push = pointerY < top ? pointerY - top : pointerY > bottom ? pointerY - bottom : 0;
      // only as far as the list goes: the row can't go further than the first or last place
      if (!push || (push > 0 && current.dy >= maxDy) || (push < 0 && current.dy <= minDy)) return;
      const before = scroller.scrollTop;
      scroller.scrollTop += Math.max(-16, Math.min(16, push / 3));
      if (scroller.scrollTop === before) return;
      update();
      frame = requestAnimationFrame(autoScroll);
    };
    const onMove = (ev: PointerEvent) => {
      pointerY = ev.clientY;
      // a press that doesn't move is a click: it opens the move menu instead
      if (!dragged.current && Math.abs(pointerY - startY) < 4) return;
      // a drag, not a press: an open move menu goes away
      if (!dragged.current) setMenu(undefined);
      dragged.current = true;
      update();
      if (!frame) frame = requestAnimationFrame(autoScroll);
    };
    const finish = (drop: boolean) => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      cancelAnimationFrame(frame);
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      setDrag(undefined);
      if (drop && dragged.current && move(current.from, current.to)) {
        // a focused handle now belongs to another stop: the focus follows the dragged one
        if (document.activeElement?.classList.contains("waypoint-grip"))
          focusAfterMove.current = current.to;
      }
      // the click that follows a drag comes right after pointerup; later ones open the menu
      setTimeout(() => {
        dragged.current = false;
      });
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    // Escape puts the row back where it was
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
  };

  /** From the move menu: the stop moves one place, its handle keeps the focus. */
  const moveBy = (index: number, step: number) => {
    setMenu(undefined);
    if (move(index, index + step)) focusAfterMove.current = index + step;
    else focusAfterMove.current = index;
  };

  const [from, to] = waypoints;
  const ride =
    waypoints.length === 2 && from && to && !state.outing && !activeTrack(state) ? (
      <RideButton from={from} to={to} />
    ) : null;

  const swap = (
    <button
      type="button"
      className="icon-button small swap"
      title={t("swap")}
      aria-label={t("swap")}
      onClick={() => {
        invalidateRows((i) => i !== waypoints.length - 1 - i);
        dispatch({ type: "swapWaypoints" });
      }}
    >
      <Icon name="swap" size={16} />
    </button>
  );

  /** Where a row is drawn while another one is dragged past it. */
  const offset = (i: number): number => {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    if (drag.from < drag.to && i > drag.from && i <= drag.to) return -drag.pitch;
    if (drag.from > drag.to && i < drag.from && i >= drag.to) return drag.pitch;
    return 0;
  };

  return (
    <div
      className={`waypoints${drag ? " dragging" : ""}${waypoints.length === 2 ? " pair" : ""}`}
      ref={list}
    >
      {waypoints.map((wp, i) => {
        const isFirst = i === 0;
        const isLast = i === waypoints.length - 1;
        const label = isFirst ? t("from") : isLast ? t("to") : t("via");
        // the dot says what the row is once it lands: start, numbered stop or destination
        const at = drag ? positionAfter(i, drag) : i;
        const kind = at === 0 ? "start" : at === waypoints.length - 1 ? "end" : "via";
        const dy = offset(i);
        return (
          <div
            // public transport goes start → destination: stops in between are left out
            className={`waypoint${mode === "transit" && !isFirst && !isLast ? " skipped" : ""}${drag?.from === i ? " lifted" : ""}`}
            // biome-ignore lint/suspicious/noArrayIndexKey: a new stop takes the destination's index
            key={`${i}-${isLast}`}
            style={dy ? { transform: `translateY(${dy}px)` } : undefined}
          >
            <button
              type="button"
              className="waypoint-grip"
              aria-label={`${t("moveStop")}: ${wp?.name ?? label}`}
              aria-describedby={hintId}
              title={t("moveStop")}
              aria-expanded={menu === i}
              // focused by a click or tap: no keyboard focus ring (the open menu shows it pressed)
              data-pointer={pointerGrip === i ? "" : undefined}
              {...(menu === i ? { "aria-controls": `${hintId}-menu` } : {})}
              onPointerDown={(e) => startDrag(e, i)}
              onClick={(e) => {
                if (dragged.current) return;
                // detail 0: Enter or Space, not a click or tap
                menuByKey.current = e.detail === 0;
                // a press doesn't focus the handle (pointerdown is taken for dragging): it
                // should, so Escape and Tab work from there
                if (!menuByKey.current) e.currentTarget.focus({ preventScroll: true });
                setPointerGrip(menuByKey.current ? undefined : i);
                setMenu(menu === i ? undefined : i);
              }}
              onBlur={() => setPointerGrip(undefined)}
              onKeyDown={(e) => {
                setPointerGrip(undefined);
                const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                if (!step) return;
                e.preventDefault();
                if (move(i, i + step)) focusAfterMove.current = i + step;
              }}
            >
              <Icon name="grip" size={16} />
            </button>
            {menu === i ? (
              // biome-ignore lint/a11y/useSemanticElements: a fieldset would draw a box around two buttons
              <div
                className="grip-menu"
                id={`${hintId}-menu`}
                role="group"
                aria-label={`${t("moveStop")}: ${wp?.name ?? label}`}
              >
                <button type="button" disabled={isFirst} onClick={() => moveBy(i, -1)}>
                  <Icon name="arrow-up" size={16} />
                  <span>{t("moveUp")}</span>
                </button>
                <button type="button" disabled={isLast} onClick={() => moveBy(i, 1)}>
                  <Icon name="arrow-down" size={16} />
                  <span>{t("moveDown")}</span>
                </button>
              </div>
            ) : null}
            <span className={`waypoint-dot ${kind}`} aria-hidden>
              {kind === "via" ? at : ""}
            </span>
            <PlaceInput
              value={wp}
              initialQuery={isLast ? state.destinationQuery : undefined}
              choiceKey={rowVersions[i] ?? 0}
              onEdit={isFirst ? cancelStart : undefined}
              placeholder={label}
              ariaLabel={label}
              description={
                wp && isApproximate(wp)
                  ? t("importRoughAddress")
                  : drag
                    ? undefined
                    : legs[i - 1]?.durationFrom
              }
              allowMyLocation
              // the panel is only as tall as its fields: the list goes past its bottom edge
              floating
              suggestions={suggestions}
              // the first field still to fill in (keyboard users land there)
              autoFocus={!state.destinationQuery && i === waypoints.findIndex((w) => !w)}
              onChange={(place) => {
                advance.current = !!place;
                dispatch({ type: "setWaypoint", index: i, place });
              }}
              trailing={
                <button
                  type="button"
                  className={`icon-button small${picking === i ? " active" : ""}`}
                  title={t("chooseOnMap")}
                  aria-label={t("chooseOnMap")}
                  aria-pressed={picking === i}
                  onClick={() => {
                    if (picking !== i) invalidateRows((j) => j === i);
                    dispatch({ type: "pickOnMap", index: picking === i ? undefined : i });
                  }}
                >
                  <Icon name="pin" size={16} />
                </button>
              }
            />
            {waypoints.length > 2 ? (
              <button
                type="button"
                className="icon-button small"
                title={t("removeStop")}
                aria-label={t("removeStop")}
                onClick={() => {
                  invalidateRows((j) => j >= i);
                  dispatch({ type: "removeWaypoint", index: i });
                }}
              >
                <Icon name="close" size={16} />
              </button>
            ) : null}
          </div>
        );
      })}
      {/* two stops: beside the fields, between them; more: in the row below (the × column
          is taken), where it reverses the whole trip */}
      {waypoints.length === 2 ? swap : null}
      {mode !== "transit" || waypoints.length > 2 || ride ? (
        <div className="waypoint-tools">
          {mode !== "transit" ? (
            <button
              type="button"
              className="link-button"
              onClick={() => dispatch({ type: "addWaypoint" })}
            >
              <Icon name="plus" size={16} /> {t("addStop")}
            </button>
          ) : null}
          {ride}
          {optimize}
          {waypoints.length > 2 ? swap : null}
        </div>
      ) : null}
      {picking !== undefined ? <p className="hint">{t("chooseOnMap")}</p> : null}
      {mode === "transit" && waypoints.length > 2 ? (
        <p className="hint">{t("transitNoStops")}</p>
      ) : null}
      <span className="visually-hidden" id={hintId}>
        {t("moveStopHint")}
      </span>
      <span className="visually-hidden" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}

/** The position row `i` takes when the drag ends now. */
function positionAfter(i: number, drag: Drag): number {
  if (i === drag.from) return drag.to;
  if (drag.from < drag.to && i > drag.from && i <= drag.to) return i - 1;
  if (drag.from > drag.to && i < drag.from && i >= drag.to) return i + 1;
  return i;
}

/** The nearest ancestor that scrolls vertically (the panel, or the sheet on a phone). */
function scrollParent(el: HTMLElement): HTMLElement | undefined {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if ((overflowY === "auto" || overflowY === "scroll") && p.scrollHeight > p.clientHeight)
      return p;
  }
  return undefined;
}
