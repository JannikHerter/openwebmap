import type {
  GeoJSONSource,
  MapMouseEvent,
  MapMovementEvent,
  MapTouchEvent,
  Marker,
} from "maplibre-gl";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { gl } from "../map/gl.ts";
import { visibleCentre } from "../map/MapKeyboard.tsx";
import { useMap } from "../map/MapView.tsx";
import { useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useSheetHeight } from "../ui/layout.ts";
import {
  areaM2,
  change,
  drawn,
  formatArea,
  type History,
  lengthM,
  middle,
  redo,
  type Shape,
  undo,
  without,
} from "./outline.ts";
import "./measureTool.css";

const SOURCE = "owm-measure";
/** A finger carries the point this far above itself, or it would hide it. */
const LIFT_PX = 48;
/** A shorter piece has no room for its length between its points. */
const LABEL_PX = 80;
/** What an arrow key moves a point by, with Shift one pixel. */
const STEP_PX = 10;
const ARROWS: Record<string, [number, number] | undefined> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

interface Preview {
  from: { x: number; y: number };
  aim: { x: number; y: number };
  at: LngLat;
}

interface HandleProps {
  at: LngLat;
  name: string;
  /** A piece of the line: its length, and its ends. */
  piece?: { text: string; ends: [LngLat, LngLat] };
  chosen?: boolean;
  /** Dragging it moves the map. */
  loose?: boolean;
  onPress: () => void;
  onDrag: (at: LngLat) => void;
  onDrop: (at: LngLat) => void;
  onCancel: () => void;
  onFocus?: () => void;
  onKey?: (e: KeyboardEvent) => void;
}

/**
 * A point, or the length on a piece (dragged, it becomes a point): a button on the map. A marker,
 * not a layer: it takes the finger, the mouse and the focus, and the map stays where it is.
 */
function Handle(props: HandleProps) {
  const map = useMap();
  const now = useRef(props);
  now.current = props;
  const marker = useRef<Marker>(undefined);

  useEffect(() => {
    if (!map) return;
    const el = document.createElement("button");
    el.type = "button";
    el.className = now.current.piece ? "measure-piece" : "measure-point";
    el.append(document.createElement("span"));
    const handle = new gl.Marker({
      element: el,
      // a tap is never quite still
      clickTolerance: matchMedia("(pointer: coarse)").matches ? 8 : 3,
    });
    let lift = 0;
    let moved = false;
    let pinch = false;
    el.onpointerdown = (e) => {
      lift = e.pointerType === "touch" ? LIFT_PX : 0;
      moved = pinch = false;
      // let go over a panel or outside the window too: the map wouldn't hear of it, and the point
      // would follow the mouse from then on
      el.setPointerCapture(e.pointerId);
    };
    // the system took the finger. The marker only knows the map's "touchend"
    el.ontouchcancel = (originalEvent) => {
      moved = false;
      map.fire("touchend", { originalEvent });
      now.current.onCancel();
    };
    // a second finger zooms the map: the first one doesn't take the point along
    const onTouch = (e: MapTouchEvent) => {
      pinch = e.points.length > 1;
    };
    map.on("touchstart", onTouch);
    // none of these is the map's: no new point, no menu, no panning by the arrow keys
    el.onclick = (e) => {
      e.stopPropagation();
      // the click that ends a drag (`detail` 0: a key)
      if (!moved || !e.detail) now.current.onPress();
    };
    el.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    el.onfocus = () => now.current.onFocus?.();
    el.onkeydown = el.onkeyup = el.onblur = (e: Event) => now.current.onKey?.(e as KeyboardEvent);
    handle.on("drag", () => {
      if (pinch) return void handle.setLngLat(now.current.at);
      moved = true;
      const p = map.project(handle.getLngLat());
      if (lift) handle.setLngLat(map.unproject([p.x, p.y - lift]));
      now.current.onDrag(handle.getLngLat().toArray());
    });
    handle.on("dragend", () => {
      if (moved) now.current.onDrop(handle.getLngLat().toArray());
    });
    handle.setLngLat(now.current.at).addTo(map);
    marker.current = handle;
    return () => {
      map.off("touchstart", onTouch);
      handle.remove();
    };
  }, [map]);

  const { at, name, piece, chosen, loose } = props;
  useEffect(() => {
    const el = marker.current?.setLngLat(at).setDraggable(!loose).getElement();
    if (!map || !el) return;
    el.setAttribute("aria-label", name);
    el.classList.toggle("chosen", !!chosen);
    el.classList.toggle("loose", !!loose);
    if (chosen) el.focus({ preventScroll: true });
    if (!piece) return;
    (el.firstChild as HTMLElement).textContent = piece.text;
    const fit = () => {
      const a = map.project(piece.ends[0]);
      const b = map.project(piece.ends[1]);
      el.classList.toggle("short", Math.hypot(a.x - b.x, a.y - b.y) < LABEL_PX);
    };
    fit();
    map.on("move", fit);
    return () => {
      map.off("move", fit);
    };
  }, [map, at, name, piece, chosen, loose]);
  return null;
}

/** The length on a piece. Pressed or dragged it becomes a point there (`via`, while it is). */
function Piece({
  ends,
  via,
  onDrag,
  onDrop,
  onCancel,
}: {
  ends: [LngLat, LngLat];
  via: LngLat | undefined;
} & Pick<HandleProps, "onDrag" | "onDrop" | "onCancel">) {
  const { formatMeasuredDistance } = useDistances();
  const [a, b] = ends;
  const at = middle(a, b);
  const text = (via ? [distanceM(a, via), distanceM(via, b)] : [distanceM(a, b)])
    .map(formatMeasuredDistance)
    .join(" + ");
  return (
    <Handle
      at={via ?? at}
      name={`${text}, ${t("measureAdd")}`}
      piece={{ text, ends }}
      onPress={() => onDrop(at)}
      onDrag={onDrag}
      onDrop={onDrop}
      onCancel={onCancel}
    />
  );
}

/**
 * Measures a line from `start`, or the area it encloses once it is closed. MapLibre draws the
 * line. Only the provisional piece moves with the camera, and the points are markers.
 */
export function MeasureTool({ start }: { start: LngLat }) {
  const distances = useDistances();
  const { formatMeasuredDistance } = distances;
  const map = useMap();
  const dispatch = useDispatch();
  const [history, setHistory] = useState<History>(() => ({
    now: { points: [start], closed: false },
    past: [],
    undone: [],
  }));
  const { now } = history;
  /** The point the keys and "Remove point" are about. */
  const [chosen, setChosen] = useState<number>();
  /** A point on its way, not in the history yet; `added`: it was a piece's length. */
  const [moving, setMoving] = useState<{ i: number; at: LngLat; added: boolean }>();
  const shape = useMemo(
    (): Shape =>
      moving
        ? { ...now, points: now.points.toSpliced(moving.i, moving.added ? 0 : 1, moving.at) }
        : now,
    [now, moving],
  );
  const { points, closed } = shape;
  const line = useMemo(() => drawn(shape), [shape]);
  const total = useMemo(() => lengthM(shape), [shape]);
  const area = useMemo(() => (closed ? areaM2(points) : undefined), [closed, points]);
  // a closed shape is complete: moving the map only looks around
  const last = closed ? undefined : points.at(-1);
  const [preview, setPreview] = useState<Preview>();
  const bar = useRef<HTMLDivElement>(null);
  const aim = useRef<Preview["aim"]>(undefined);
  // Read the layout at the start of a gesture and when the panels resize, not every frame.
  const update = useCallback(
    (e?: MapMovementEvent) => {
      if (!map || !last || (!aim.current && !e?.originalEvent)) return;
      if (!aim.current || !e) aim.current = visibleCentre(map);
      if (!aim.current) return setPreview(undefined);
      const at = map.unproject([aim.current.x, aim.current.y]).toArray();
      setPreview({ from: map.project(last), aim: aim.current, at });
      setChosen(undefined);
    },
    [map, last],
  );
  useSheetHeight(update);

  const stopAiming = useCallback(() => {
    aim.current = undefined;
    setPreview(undefined);
  }, []);
  useEffect(() => {
    if (!map || !last) return;
    const resize = new ResizeObserver(() => update());
    if (bar.current) resize.observe(bar.current);
    map.on("move", update);
    return () => {
      resize.disconnect();
      map.off("move", update);
      // A tap, Add point or Undo starts a fresh leg. Don't start one on an automatic camera move.
      stopAiming();
    };
  }, [map, last, update, stopAiming]);

  const go = useCallback((step: (h: History) => History) => {
    setHistory(step);
    setMoving(undefined);
    setChosen(undefined);
  }, []);
  const add = useCallback(
    (at: LngLat) => go((h) => change(h, { ...h.now, points: [...h.now.points, at] })),
    [go],
  );
  const setClosed = (on: boolean) => go((h) => change(h, { ...h.now, closed: on }));
  const remove = (i: number) => go((h) => change(h, without(h.now, i)));
  const move = (i: number, at: LngLat, added = false) => {
    stopAiming();
    setMoving({ i, at, added });
  };
  const drop = (i: number, at: LngLat, added = false) => {
    go((h) => change(h, { ...h.now, points: h.now.points.toSpliced(i, added ? 0 : 1, at) }));
    choose(i);
  };
  const choose = (i: number) => {
    stopAiming();
    setChosen(i);
  };

  useEffect(() => {
    if (!map) return;
    const onClick = ({ lngLat }: MapMouseEvent) =>
      closed ? setChosen(undefined) : add(lngLat.toArray());
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [map, closed, add]);

  useEffect(() => {
    if (!map) return;
    map.addSource(SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "owm-measure-fill",
      type: "fill",
      source: SOURCE,
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": "#2563eb", "fill-opacity": 0.2 },
    });
    // white casing keeps the dark line visible on the dark map and on imagery
    map.addLayer({
      id: "owm-measure-casing",
      type: "line",
      source: SOURCE,
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#ffffff", "line-width": 5.5, "line-opacity": 0.9 },
    });
    map.addLayer({
      id: "owm-measure-line",
      type: "line",
      source: SOURCE,
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#111827", "line-width": 2.5, "line-dasharray": [2, 1.5] },
    });
    return () => {
      for (const id of ["owm-measure-line", "owm-measure-casing", "owm-measure-fill"])
        if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map]);

  useEffect(() => {
    const feature = (geometry: GeoJSON.Geometry) =>
      ({ type: "Feature", geometry, properties: {} }) as const;
    (map?.getSource(SOURCE) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: [
        ...(line.length > 1 ? [feature({ type: "LineString", coordinates: line })] : []),
        ...(area ? [feature({ type: "Polygon", coordinates: [line] })] : []),
      ],
    });
  }, [map, line, area]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Escape that closed something else first (a popup, an open dialog such as "?")
      if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        dispatch({ type: "stopMeasure" });
      }
      if (e.target instanceof Element && e.target.matches("input, textarea")) return;
      const key = e.ctrlKey || e.metaKey ? e.key.toLowerCase() : "";
      if (e.key === "Backspace" || (key === "z" && !e.shiftKey)) go(undo);
      else if (key === "z" || key === "y") go(redo);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dispatch, go]);

  /** Where the arrow keys have moved the point while one is down. */
  const steered = useRef<LngLat>(undefined);
  /** The keys on point `i`. A run of arrow keys is one step to undo: it ends with the key. */
  const onKey = (i: number, e: KeyboardEvent) => {
    if (e.type !== "keydown") {
      const at = steered.current;
      steered.current = undefined;
      if (!at) return;
      drop(i, at);
      // on to somewhere else: don't call the focus back
      if (e.type === "blur") setChosen(undefined);
      return;
    }
    const arrow = e.ctrlKey || e.metaKey || e.altKey ? undefined : ARROWS[e.key];
    if (arrow && map) {
      const p = map.project(steered.current ?? (points[i] as LngLat));
      const step = e.shiftKey ? 1 : STEP_PX;
      const at = map.unproject([p.x + arrow[0] * step, p.y + arrow[1] * step]).toArray();
      steered.current = at;
      move(i, at);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      remove(i);
      map?.getCanvas().focus({ preventScroll: true });
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const length = formatMeasuredDistance(
    total + (last && preview ? distanceM(last, preview.at) : 0),
  );
  const perimeter = t("measurePerimeter", { distance: length });
  const crossed = closed && area === undefined;
  const reading = crossed ? perimeter : area === undefined ? length : formatArea(area, distances);
  const detail = crossed ? t("measureCross") : closed && perimeter;
  // Screen readers hear the total once the map rests. Emptied first: adding the point keeps
  // the total, and the same words again are only read if the region changes.
  const [spoken, setSpoken] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: also when a new point keeps the total
  useEffect(() => {
    setSpoken("");
    const timer = setTimeout(() => setSpoken(detail ? `${reading}. ${detail}` : reading), 400);
    return () => clearTimeout(timer);
  }, [now, reading, detail]);

  // While a length is dragged the other handles stay: a new one in between would take over the
  // element under the finger.
  const held = moving?.added ? drawn(now) : line;
  const leg = preview && `M${preview.from.x} ${preview.from.y} L${preview.aim.x} ${preview.aim.y}`;
  return (
    <>
      {preview ? (
        <svg className="measure-aim" aria-hidden="true" fill="none">
          <path d={leg} stroke="white" strokeWidth="5" />
          <path d={leg} stroke="#111827" strokeWidth="2" />
          <g transform={`translate(${preview.aim.x} ${preview.aim.y})`}>
            <circle r="11" stroke="white" strokeWidth="5" />
            <circle r="11" stroke="#111827" strokeWidth="2" />
            <circle r="3" fill="#111827" stroke="white" strokeWidth="1.5" />
          </g>
        </svg>
      ) : null}
      {held.map((at, i) => {
        const next = held[i + 1];
        const closes = i === 0 && !closed && points.length > 2;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: Tab follows the line because of it
          <Fragment key={i}>
            {i < now.points.length ? (
              <Handle
                at={at}
                name={t("measurePoint", { n: i + 1 })}
                chosen={chosen === i}
                // It lies where the next drag of the map starts: under the target, or where the
                // menu was. Tapped, it can be dragged as the others.
                loose={!closed && i === now.points.length - 1 && chosen !== i}
                onPress={() => (closes ? setClosed(true) : choose(i))}
                onFocus={() => choose(i)}
                onDrag={(to) => move(i, to)}
                onDrop={(to) => drop(i, to)}
                onCancel={() => setMoving(undefined)}
                onKey={(e) => onKey(i, e)}
              />
            ) : null}
            {next ? (
              <Piece
                ends={[at, next]}
                via={moving?.added && moving.i === i + 1 ? moving.at : undefined}
                onDrag={(to) => move(i + 1, to, true)}
                onDrop={(to) => drop(i + 1, to, true)}
                onCancel={() => setMoving(undefined)}
              />
            ) : null}
          </Fragment>
        );
      })}
      <div
        ref={bar}
        className="measure-bar"
        role="status"
        aria-label={t("measureDistance")}
        aria-live="off"
      >
        <div>
          <strong className="measure-total">{reading}</strong>
          {detail ? <span>{detail}</span> : null}
          {crossed ? null : (
            <span className="muted">
              {t(
                chosen !== undefined
                  ? "measureMove"
                  : closed
                    ? "measureEdit"
                    : points.length > 2
                      ? "measureClose"
                      : "measureHint",
              )}
            </span>
          )}
        </div>
        {chosen !== undefined ? (
          <button
            type="button"
            className="action"
            disabled={points.length < 2}
            onClick={() => remove(chosen)}
          >
            {t("measureRemove")}
          </button>
        ) : closed ? null : (
          <button
            type="button"
            className="action primary"
            disabled={!preview}
            onClick={() => preview && add(preview.at)}
          >
            {t("measureAdd")}
          </button>
        )}
        <button
          type="button"
          className={closed ? "action active" : "action"}
          aria-pressed={closed}
          disabled={points.length < 3}
          onClick={() => setClosed(!closed)}
        >
          {t("measureArea")}
        </button>
        <span className="measure-steps">
          {(
            [
              ["undo", undo, history.past],
              ["redo", redo, history.undone],
            ] as const
          ).map(([name, step, steps]) => (
            <button
              key={name}
              type="button"
              className="icon-button"
              aria-label={t(name)}
              title={t(name)}
              disabled={!steps.length}
              onClick={() => go(step)}
            >
              <Icon name={name} />
            </button>
          ))}
        </span>
        <button type="button" className="action" onClick={() => dispatch({ type: "stopMeasure" })}>
          {t("done")}
        </button>
      </div>
      <span className="visually-hidden" aria-live="polite" data-testid="measure-announcement">
        {spoken}
      </span>
    </>
  );
}
