import { useEffect, useId, useMemo, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { PlaceInput } from "../search/PlaceInput.tsx";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { moveItem } from "./order.ts";

interface Drag {
  from: number;
  to: number;
  /** How far the pointer moved since the drag began (px). */
  dy: number;
  /** Distance from one row to the next (row height + gap), measured when the drag began. */
  pitch: number;
}

/**
 * Start, stops and destination. Each row has a handle to drag it to another place in the
 * order (mouse, touch or pen); on the keyboard the handle moves its stop with ↑ and ↓.
 */
export function Waypoints({ optimize }: { optimize: React.ReactNode }) {
  const { waypoints, mode, picking } = useAppState();
  const dispatch = useDispatch();
  const [saved] = useStored<Place[]>("saved", []);
  const [recent] = useStored<Place[]>("recent", []);
  const suggestions = useMemo(() => [...saved, ...recent].slice(0, 6), [saved, recent]);
  const [drag, setDrag] = useState<Drag>();
  const [announcement, setAnnouncement] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const hintId = useId();
  /** After a move by keyboard: the handle to focus once the rows are drawn again. */
  const focusAfterMove = useRef<number | undefined>(undefined);

  useEffect(() => {
    const index = focusAfterMove.current;
    if (index === undefined) return;
    focusAfterMove.current = undefined;
    list.current?.querySelectorAll<HTMLElement>(".waypoint-grip")[index]?.focus();
  });

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= waypoints.length) return false;
    dispatch({ type: "setWaypoints", waypoints: moveItem(waypoints, from, to) });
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
    const pitch = second.getBoundingClientRect().top - first.getBoundingClientRect().top;
    const startY = e.clientY;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    let current: Drag = { from: index, to: index, dy: 0, pitch };
    setDrag(current);
    // the row stays within the list: from the first place to the last
    const minDy = -index * pitch;
    const maxDy = (waypoints.length - 1 - index) * pitch;
    const onMove = (ev: PointerEvent) => {
      const dy = Math.max(minDy, Math.min(maxDy, ev.clientY - startY));
      current = { ...current, dy, to: index + Math.round(dy / pitch) };
      setDrag(current);
    };
    const finish = (drop: boolean) => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      setDrag(undefined);
      if (drop) move(current.from, current.to);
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

  const swap = (
    <button
      type="button"
      className="icon-button small swap"
      title={t("swap")}
      aria-label={t("swap")}
      onClick={() => dispatch({ type: "swapWaypoints" })}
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
            // biome-ignore lint/suspicious/noArrayIndexKey: waypoints have no identity besides their position
            key={`${i}-${waypoints.length}`}
            style={dy ? { transform: `translateY(${dy}px)` } : undefined}
          >
            <button
              type="button"
              className="waypoint-grip"
              aria-label={`${t("moveStop")}: ${wp?.name ?? label}`}
              aria-describedby={hintId}
              title={t("moveStop")}
              onPointerDown={(e) => startDrag(e, i)}
              onKeyDown={(e) => {
                const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                if (!step) return;
                e.preventDefault();
                if (move(i, i + step)) focusAfterMove.current = i + step;
              }}
            >
              <Icon name="grip" size={16} />
            </button>
            <span className={`waypoint-dot ${kind}`} aria-hidden>
              {kind === "via" ? at : ""}
            </span>
            <PlaceInput
              value={wp}
              placeholder={label}
              ariaLabel={label}
              allowMyLocation
              suggestions={suggestions}
              // the first field still to fill in (keyboard users land there)
              autoFocus={i === waypoints.findIndex((w) => !w)}
              onChange={(place) => {
                dispatch({ type: "setWaypoint", index: i, place });
                // on to the next field still empty (after the list has closed)
                if (!place) return;
                const next = waypoints.findIndex((w, j) => j !== i && !w);
                if (next >= 0)
                  setTimeout(() => {
                    document
                      .querySelectorAll<HTMLInputElement>(".waypoints .place-input input")
                      [next]?.focus();
                  }, 200);
              }}
              trailing={
                <button
                  type="button"
                  className={`icon-button small${picking === i ? " active" : ""}`}
                  title={t("chooseOnMap")}
                  aria-label={t("chooseOnMap")}
                  aria-pressed={picking === i}
                  onClick={() =>
                    dispatch({ type: "pickOnMap", index: picking === i ? undefined : i })
                  }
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
                onClick={() => dispatch({ type: "removeWaypoint", index: i })}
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
      {mode !== "transit" || waypoints.length > 2 ? (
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
