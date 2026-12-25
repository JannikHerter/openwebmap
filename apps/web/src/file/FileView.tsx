import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { ProfileChart } from "../directions/ElevationChart.tsx";
import type { StreetMode } from "../directions/valhalla.ts";
import { Review } from "../importer/ImportDialog.tsx";
import { readApart } from "../importer/readApart.ts";
import { type Imported, MAX_FILE_BYTES } from "../importer/readFiles.ts";
import { MAX_POINTS, type Shape } from "../importer/shapes.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatCount } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t, tn } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { PlaceRows } from "../place/PlaceList.tsx";
import { useAppState, useDispatch } from "../state.tsx";
import { followTrack, MAX_TRACK_M } from "../trip/track.ts";
import { Icon } from "../ui/Icon.tsx";
import { fitPadding, fitWhenTaller, reveal } from "../ui/layout.ts";
import { terrainHeights } from "./heights.ts";
import { boundsOf, type OpenFile, openFile } from "./openFile.ts";
import { lengthM, profileOf, type Samples, sample } from "./profile.ts";
import "./fileView.css";

export { FileLayer } from "./FileLayer.tsx";

/** More rows than this are no list to look through: the others can be tapped on the map. */
const MAX_ROWS = 100;

const tooBig = () => t("fileTooBig", { mb: MAX_FILE_BYTES / 1e6, points: formatCount(MAX_POINTS) });

/** Reads files that were picked, dropped or opened with the app, and shows them or says why not. */
export function FileOpener({ files, onDone }: { files: File[]; onDone: () => void }) {
  const dispatch = useDispatch();
  const [state, setState] = useState<{ message: string } | { review: Imported }>();
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    setState(undefined);
    const controller = new AbortController();
    const show = (read: Imported) => {
      if (read.drawing?.length || read.items.some((item) => item.lngLat && !item.approximate)) {
        dispatch(openFile(files, read));
        done.current();
      } else if (read.items.length) setState({ review: read });
      else
        setState({
          message: read.tooBig ? tooBig() : t(read.damaged ? "fileDamaged" : "fileNothing"),
        });
    };
    readApart(files, controller.signal).then(show, () => {
      // (else another file came meanwhile)
      if (!controller.signal.aborted) setState({ message: t("viewFailed") });
    });
    return () => controller.abort();
  }, [files, dispatch]);

  // a list without positions (Google's): nothing to look at, but the search can find its places
  if (state && "review" in state) return <Review read={state.review} onDone={onDone} />;
  return (
    <div className="saved-notice" role={state ? "alert" : "status"}>
      <p>{state?.message ?? t("importReading")}</p>
      <button
        type="button"
        className="icon-button small"
        aria-label={t("close")}
        title={t("close")}
        onClick={onDone}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

/** "2 tracks · 1 area · 5 places" */
function summaryOf({ drawing, places }: OpenFile): string {
  const tracks = drawing.filter((shape) => shape.lines.length).length;
  const areas = drawing.length - tracks;
  return [
    tracks ? tn("fileTracks", tracks) : "",
    areas ? tn("fileAreas", areas) : "",
    places.length ? tn("sharedListPlaces", places.length) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The files the map has moved to: not again on the way back to one. */
const seen = new WeakSet<OpenFile>();

/** On the home screen: the way back to the file on the map, and to closing it. */
export function FileRow() {
  const { file } = useAppState();
  const dispatch = useDispatch();
  if (!file) return null;
  return (
    // (the class shows it on phones too)
    <section className="place-list shortcuts">
      <ul>
        <li>
          <button
            type="button"
            className="list-item"
            onClick={() => {
              // (the way back to the home screen took the map back too)
              seen.delete(file);
              dispatch({ type: "showFile" });
            }}
          >
            <Icon name="directions" />
            <span>
              <span className="result-name" dir="auto">
                {file.name}
              </span>
              <span className="result-address">{summaryOf(file)}</span>
            </span>
          </button>
          <button
            type="button"
            className="icon-button small"
            aria-label={t("fileClose")}
            title={t("fileClose")}
            onClick={() => dispatch({ type: "closeFile" })}
          >
            <Icon name="close" size={14} />
          </button>
        </li>
      </ul>
    </section>
  );
}

function fit(map: MapLibreMap, shapes: Shape[], points?: LngLat[]) {
  const bounds = boundsOf(shapes, points);
  if (bounds)
    fitWhenTaller(map, () =>
      map.fitBounds(bounds, { ...fitPadding(map), maxZoom: 16, duration: 600 }),
    );
}

/** What is in the opened file: its tracks with length and heights, its places, what to do with them. */
export function FilePanel() {
  const { file } = useAppState();
  return file ? <Opened key={file.id} file={file} /> : null;
}

function Opened({ file }: { file: OpenFile }) {
  const { fileShape } = useAppState();
  const map = useMap();
  const dispatch = useDispatch();
  const [message, setMessage] = useState<string>();
  const [reviewing, setReviewing] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const selected = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!map || seen.has(file)) return;
    seen.add(file);
    fit(
      map,
      file.drawing,
      file.places.map((p) => p.lngLat),
    );
    // (the button that picked it is gone with its panel)
    if (!document.activeElement || document.activeElement === document.body)
      title.current?.focus({ preventScroll: true });
  }, [map, file]);

  const { drawing, places, items } = file;
  const shape = drawing[fileShape ?? -1];
  return (
    <section className="file-panel" aria-label={file.name}>
      <h2 ref={title} tabIndex={-1} dir="auto">
        {file.name}
      </h2>
      <p className="muted">{summaryOf(file)}</p>
      {file.tooBig ? <p>{tooBig()}</p> : null}
      {file.damaged ? <p>{t("fileDamaged")}</p> : null}
      <div className="file-actions">
        {items.length ? (
          <button type="button" className="action" onClick={() => setReviewing(true)}>
            <Icon name="star" size={16} />
            <span>{t("fileSavePlaces")}</span>
          </button>
        ) : null}
        <button
          type="button"
          className="action"
          onClick={() => {
            // to what was there before it: the panel is an entry of its own
            window.history.back();
            dispatch({ type: "closeFile" });
          }}
        >
          <Icon name="close" size={16} />
          <span>{t("fileClose")}</span>
        </button>
      </div>
      {message ? (
        <p className="status" role="status">
          {message}
        </p>
      ) : null}
      {shape ? (
        <section ref={selected} className="file-panel" aria-label={nameOf(drawing, shape)}>
          {drawing.length > 1 || (shape.name && shape.name !== file.name) ? (
            <h3 dir="auto">{nameOf(drawing, shape)}</h3>
          ) : null}
          {shape.lines.length ? <Track key={fileShape} shape={shape} /> : null}
        </section>
      ) : null}
      {drawing.length > 1 ? (
        <div className="place-list">
          <h3>{t("fileContents")}</h3>
          <ul>
            {drawing.slice(0, MAX_ROWS).map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: its number is what it is known by
              <li key={i}>
                <ShapeRow
                  name={nameOf(drawing, row)}
                  shape={row}
                  pressed={i === fileShape}
                  onSelect={() => {
                    dispatch({ type: "showFile", shape: i });
                    if (map) fit(map, [row]);
                    requestAnimationFrame(() => reveal(selected.current));
                  }}
                />
              </li>
            ))}
          </ul>
          {drawing.length > MAX_ROWS ? (
            <p className="hint">{t("fileMore", { n: drawing.length - MAX_ROWS })}</p>
          ) : null}
        </div>
      ) : null}
      {places.length ? (
        <div className="place-list">
          <h3>{tn("sharedListPlaces", places.length)}</h3>
          <PlaceRows
            places={places}
            onOpen={(place) => dispatch({ type: "showPlace", place, fromDirectory: true })}
          />
        </div>
      ) : null}
      <p className="hint">{t("fileHint")}</p>
      {reviewing ? (
        <Review
          read={file}
          onDone={(outcome) => {
            setReviewing(false);
            setMessage(outcome);
          }}
        />
      ) : null}
    </section>
  );
}

/** The file's name for it, else its number among those of its kind. */
function nameOf(drawing: Shape[], shape: Shape): string {
  if (shape.name) return shape.name;
  const isTrack = shape.lines.length > 0;
  const alike = drawing.filter((other) => other.lines.length > 0 === isTrack);
  return t(isTrack ? "fileTrackN" : "fileAreaN", { n: alike.indexOf(shape) + 1 });
}

function ShapeRow({
  name,
  shape,
  pressed,
  onSelect,
}: {
  name: string;
  shape: Shape;
  pressed: boolean;
  onSelect: () => void;
}) {
  const { formatDistance } = useDistances();
  const length = useMemo(() => lengthM(shape.lines), [shape]);
  return (
    <button type="button" className="list-item" aria-pressed={pressed} onClick={onSelect}>
      <Icon name={shape.lines.length ? "directions" : "map"} />
      <span>
        <span className="result-name" dir="auto">
          {name}
        </span>
        {length ? <span className="result-address">{formatDistance(length)}</span> : null}
      </span>
    </button>
  );
}

const MODES = [
  ["pedestrian", "walk"],
  ["bicycle", "bike"],
  ["auto", "car"],
] as const satisfies ReadonlyArray<[StreetMode, string]>;

function Track({ shape }: { shape: Shape }) {
  const { formatDistance } = useDistances();
  const dispatch = useDispatch();
  const [error, setError] = useState<string>();
  const { lines } = shape;
  const length = useMemo(() => lengthM(lines), [lines]);
  const gaps = lines.length - 1;

  const follow = (mode: StreetMode) => {
    // (the router knows no longitude beyond 180°)
    const trip = followTrack(
      lines.flatMap(({ points }) =>
        points.map(
          ([lon, lat]): LngLat => [
            Math.abs(lon) > 180 ? ((((lon + 180) % 360) + 360) % 360) - 180 : lon,
            lat,
          ],
        ),
      ),
    );
    if (trip === "too-long")
      return setError(t("trackTooLong", { distance: formatDistance(MAX_TRACK_M) }));
    if (!trip) return;
    dispatch({ type: "setMode", mode });
    dispatch(trip);
  };

  return (
    <>
      <p>
        <strong>{formatDistance(length)}</strong>
      </p>
      {gaps > 0 ? <p className="hint">{tn("fileGaps", gaps)}</p> : null}
      {length ? <Heights shape={shape} /> : null}
      {length ? (
        <>
          <h3>{t("fileFollow")}</h3>
          <div className="file-actions">
            {MODES.map(([mode, label]) => (
              <button key={mode} type="button" className="action" onClick={() => follow(mode)}>
                <Icon name={label} size={16} />
                <span>{t(label)}</span>
              </button>
            ))}
          </div>
          {error ? (
            <p className="status error" role="alert">
              {error}
            </p>
          ) : null}
          <p className="hint">{t("fileFollowHint")}</p>
        </>
      ) : null}
    </>
  );
}

/** The terrain's heights of a track, once they are there: choosing it again asks for nothing. */
const known = new WeakMap<Shape, number[]>();

function useTerrain(shape: Shape, { points }: Samples) {
  const [heights, setHeights] = useState(() => known.get(shape));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once more with each attempt
  useEffect(() => {
    if (known.has(shape)) return;
    const controller = new AbortController();
    setFailed(false);
    terrainHeights(points, controller.signal).then(
      (read) => {
        known.set(shape, read);
        if (!controller.signal.aborted) setHeights(read);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [shape, points, attempt]);
  return { heights, failed, again: () => setAttempt((n) => n + 1) };
}

/** Climb and height profile: with our terrain's heights, or on request (or without those) the file's. */
function Heights({ shape }: { shape: Shape }) {
  const samples = useMemo(() => sample(shape.lines), [shape]);
  const { heights, failed, again } = useTerrain(shape, samples);
  const [wanted, setWanted] = useState<"terrain" | "file">("terrain");
  const terrain = useMemo(() => heights && profileOf(samples, heights), [samples, heights]);
  const own = useMemo(() => samples.heightsM && profileOf(samples, samples.heightsM), [samples]);
  const loading = !heights && !failed;
  const shown = wanted === "file" || (!terrain && !loading) ? "file" : "terrain";
  const profile = shown === "file" ? own : terrain;

  return (
    <>
      {profile ? (
        <ProfileChart
          profile={profile}
          starts={profile.starts}
          pointOf={(i) => profile.points[i]}
        />
      ) : (
        <p className="status" role="status">
          {t(loading ? "loading" : failed ? "fileHeightsFailed" : "fileHeightsNone")}
        </p>
      )}
      {own && (terrain || loading) ? (
        <fieldset className="file-actions settings-group" aria-label={t("elevationProfile")}>
          {(["terrain", "file"] as const).map((of) => (
            <button
              key={of}
              type="button"
              className={`chip-button${shown === of ? " active" : ""}`}
              aria-pressed={shown === of}
              onClick={() => setWanted(of)}
            >
              {t(of === "file" ? "fileHeightsFile" : "fileHeightsTerrain")}
            </button>
          ))}
        </fieldset>
      ) : profile ? (
        <p className="hint">{t(shown === "file" ? "fileHeightsFile" : "fileHeightsTerrain")}</p>
      ) : null}
      {failed ? (
        <button type="button" className="link-button" onClick={again}>
          {t("tryAgain")}
        </button>
      ) : null}
    </>
  );
}
