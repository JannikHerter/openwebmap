import { useEffect, useRef, useState } from "react";
import {
  fetchJunctionRoute,
  type RouteOptions,
  RoutingError,
  type StreetMode,
} from "../directions/valhalla.ts";
import { type GpxTrack, MAX_TRACK_FILE_BYTES, MAX_TRACK_M, parseTracks } from "../importer/gpx.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatDuration } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { gl } from "../map/gl.ts";
import { useMap } from "../map/MapView.tsx";
import type { Place } from "../search/photon.ts";
import { activeTrack, tripKey, useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import {
  type JunctionNetwork,
  MAX_JUNCTIONS,
  parseJunctionNumbers,
  planJunctions,
} from "./junctions.ts";
import { findMeetingPlaces, type MeetingPlace } from "./meeting.ts";
import { isLoop, roundTripPoints } from "./roundTrip.ts";
import { pin, TrackDialog, useFollowTrack } from "./TrackDialog.tsx";

const LOOP_KM: Record<StreetMode, number[]> = {
  auto: [25, 50, 100, 200],
  bicycle: [10, 25, 50, 100],
  pedestrian: [3, 5, 10, 20],
};
function RoundTrip({ mode }: { mode: StreetMode }) {
  const { formatDistance } = useDistances();
  const { waypoints, routes, selectedRoute, routeStatus } = useAppState();
  const dispatch = useDispatch();
  const choices = LOOP_KM[mode];
  const [km, setKm] = useState(choices[1] ?? 10);
  const [planned, setPlanned] = useState<{ bearing: number; km: number; drive?: Place[] }>();
  const route = routeStatus === "ready" ? routes[selectedRoute] : undefined;
  // Only compare the generated drive. Edits replace the waypoint array.
  const longDrive =
    mode === "auto" &&
    planned?.drive === waypoints &&
    planned.km === km &&
    route &&
    route.lengthM >= 1.5 * km * 1000;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a sensible length for the new mode
  useEffect(() => setKm(choices[1] ?? 10), [mode]);
  const start = waypoints[0];
  const loop = isLoop(waypoints);
  const replaces = !loop && waypoints.slice(1).some(Boolean);

  const plan = () => {
    if (!start) return;
    const bearing = ((planned?.bearing ?? 45) + 137) % 360; // a new direction on every click
    const stops = roundTripPoints(start.lngLat, km * 1000, bearing, mode);
    const points = [start, ...stops.map((p) => pin(p, t("roundTripPoint"))), start];
    setPlanned({ bearing, km, drive: mode === "auto" ? points : undefined });
    dispatch({ type: "setWaypoints", waypoints: points });
  };

  return (
    <div className="trip-tool">
      <h3>{t("roundTrip")}</h3>
      <div className="trip-row">
        <select
          aria-label={t("roundTripLength")}
          value={km}
          onChange={(e) => setKm(+e.target.value)}
        >
          {choices.map((c) => (
            <option key={c} value={c}>
              {formatDistance(c * 1000)}
            </option>
          ))}
        </select>
        <button type="button" className="action" disabled={!start} onClick={plan}>
          <Icon name="directions" size={16} />
          <span>{loop ? t("roundTripAnother") : t("roundTripPlan")}</span>
        </button>
      </div>
      {longDrive ? (
        <p className="hint" role="status">
          {t("roundTripLong", { distance: formatDistance(route.lengthM) })}
        </p>
      ) : null}
      {!start ? <p className="hint">{t("roundTripNeedsStart")}</p> : null}
      {start && replaces ? <p className="hint">{t("roundTripReplaces")}</p> : null}
    </div>
  );
}

/** Results survive opening one of them and coming back to the directions. */
const meetingResults = new Map<string, MeetingPlace[]>();
const NO_PLACES: MeetingPlace[] = [];

function useMeetingMarkers(results: MeetingPlace[]) {
  const map = useMap();
  useEffect(() => {
    if (!map) return;
    const markers = results.map(({ place }, i) => {
      const el = document.createElement("div");
      el.className = "meeting-marker";
      el.textContent = String(i + 1);
      el.setAttribute("aria-hidden", "true");
      return new gl.Marker({ element: el }).setLngLat(place.lngLat).addTo(map);
    });
    return () => {
      for (const m of markers) m.remove();
    };
  }, [map, results]);
}

function MeetingPoint({
  mode,
  options,
  shown,
}: {
  mode: StreetMode;
  options: RouteOptions;
  shown: boolean;
}) {
  const state = useAppState();
  const { waypoints } = state;
  const following = activeTrack(state) !== undefined;
  const dispatch = useDispatch();
  const [status, setStatus] = useState<"idle" | "busy" | "none" | "noRoute" | "failed">("idle");
  const people = waypoints.filter((w): w is Place => !!w);
  const key = JSON.stringify([people.map((p) => p.lngLat), mode]);
  const [results, setResults] = useState<MeetingPlace[]>(() => meetingResults.get(key) ?? []);
  const request = useRef<AbortController | undefined>(undefined);
  // the numbered pins only while their list can be seen (Trip tools open)
  useMeetingMarkers(shown ? results : NO_PLACES);

  useEffect(() => {
    setResults(meetingResults.get(key) ?? []);
    setStatus("idle");
    return () => request.current?.abort();
  }, [key]);

  // a loop or a GPX track is one person's trip, not several people meeting
  if (people.length < 2 || isLoop(waypoints) || following) return null;

  const find = () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setStatus("busy");
    findMeetingPlaces(
      people.map((p) => p.lngLat),
      mode,
      options,
      controller.signal,
    )
      .then((found) => {
        if (controller.signal.aborted) return;
        meetingResults.set(key, found ?? NO_PLACES);
        setResults(found ?? NO_PLACES);
        setStatus(!found ? "noRoute" : found.length ? "idle" : "none");
      })
      .catch((err: Error) => {
        if (err.name !== "AbortError") setStatus("failed");
      });
  };

  return (
    <div className="trip-tool">
      <h3>{t("meetingPoint")}</h3>
      <button type="button" className="action" disabled={status === "busy"} onClick={find}>
        <Icon name="pin" size={16} />
        <span>{status === "busy" ? t("meetingSearching") : t("meetingFind")}</span>
      </button>
      {status === "none" ? <p className="hint">{t("meetingNone")}</p> : null}
      {status === "noRoute" ? <p className="hint">{t("meetingNoRoute")}</p> : null}
      {status === "failed" ? <p className="status error">{t("meetingFailed")}</p> : null}
      {results.length ? (
        <ul className="meeting-list">
          {results.map(({ place, timesS }, i) => (
            <li key={place.id}>
              <button
                type="button"
                className="list-item"
                onClick={() => dispatch({ type: "showPlace", place })}
              >
                <span className="meeting-number" aria-hidden>
                  {i + 1}
                </span>
                <span>
                  <span className="result-name">{place.name}</span>
                  <span className="result-address">
                    {timesS
                      .map((time, i) => `${people[i]?.name ?? ""}: ${formatDuration(time)}`)
                      .join(" · ")}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function FollowTrack() {
  const state = useAppState();
  const dispatch = useDispatch();
  const input = useRef<HTMLInputElement>(null);
  const preview = useRef(false);
  const [choices, setChoices] = useState<GpxTrack[]>();
  const following = activeTrack(state);

  const follow = useFollowTrack();

  const load = async (file: File, original: boolean) => {
    let tracks: GpxTrack[];
    try {
      tracks = file.size > MAX_TRACK_FILE_BYTES ? [] : parseTracks(await file.text());
    } catch {
      tracks = [];
    }
    if (original && tracks.length) {
      dispatch({ type: "previewGpx", tracks });
      return;
    }
    const [only] = tracks;
    if (tracks.length === 1 && only && only.distanceM <= MAX_TRACK_M) follow(only);
    else setChoices(tracks);
  };

  return (
    <div className="trip-tool">
      <h3>{(following && state.track?.stageName) || t("trackFollow")}</h3>
      {following ? (
        <div className="trip-row">
          <span className="hint">
            {state.track?.stageName ? null : t("trackActive")} {t("trackNotShared")}
          </span>
          <button
            type="button"
            className="link-button"
            onClick={() => dispatch({ type: "clearTrack" })}
          >
            {t("trackClear")}
          </button>
        </div>
      ) : (
        <div className="trip-row">
          <button
            type="button"
            className="action"
            onClick={() => {
              preview.current = true;
              input.current?.click();
            }}
          >
            <Icon name="download" size={16} />
            <span>{t("trackOriginal")}</span>
          </button>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              preview.current = false;
              input.current?.click();
            }}
          >
            {t("trackChoose")}
          </button>
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept=".gpx,application/gpx+xml"
        hidden
        aria-label={t("trackChoose")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void load(file, preview.current);
        }}
      />
      {choices ? <TrackDialog tracks={choices} onClose={() => setChoices(undefined)} /> : null}
    </div>
  );
}

/**
 * A bike or walking trip by junction numbers (fietsknooppunten, wandelknooppunten,
 * Knotenpunkte). Only the ends are stops, so there can be up to 40 junctions.
 */
function JunctionRoute({ mode, options }: { mode: StreetMode; options: RouteOptions }) {
  const { formatDistance } = useDistances();
  const state = useAppState();
  const { waypoints } = state;
  const dispatch = useDispatch();
  const map = useMap();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const network: JunctionNetwork = mode === "bicycle" ? "cycling" : "hiking";
  // a plan still on its way when the mode changes or the panel closes is dropped
  const run = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new mode makes the old plan stale
  useEffect(() => {
    run.current++;
    setBusy(false);
    return () => {
      run.current++;
    };
  }, [mode]);

  const plan = async () => {
    const mine = ++run.current;
    const stale = () => run.current !== mine;
    setError(undefined);
    const numbers = parseJunctionNumbers(text);
    if (!numbers) return setError(t("junctionsInvalid"));
    if (numbers.length < 2) return setError(t("junctionsTooFew"));
    if (numbers.length > MAX_JUNCTIONS) return setError(t("junctionsTooMany"));
    const center = map?.getCenter();
    const near = waypoints[0]?.lngLat ?? (center ? ([center.lng, center.lat] as LngLat) : null);
    if (!near) return;
    // the trip this plan is for: dropped by the reducer if the stops changed meanwhile
    const basedOn = tripKey(state);
    setBusy(true);
    try {
      const found = await planJunctions(network, numbers, near, stale);
      if (!found || stale()) return;
      if (!found.ok)
        return setError(
          found.after
            ? t("junctionNotNear", { n: found.missing, after: found.after })
            : t("junctionNotFound", { n: found.missing }),
        );
      const track = found.points;
      const junctionRoute = await fetchJunctionRoute(track, mode, options);
      if (stale()) return;
      const first = track[0] as LngLat;
      const last = track[track.length - 1] as LngLat;
      dispatch({
        type: "setTrack",
        basedOn,
        track,
        junctionRoute,
        waypoints: [
          pin(first, t("junctionN", { n: numbers[0] ?? "" })),
          pin(last, t("junctionN", { n: numbers[numbers.length - 1] ?? "" })),
        ],
      });
    } catch (err) {
      if (!stale())
        setError(
          err instanceof RoutingError && err.tooFar
            ? t("trackTooLong", { distance: formatDistance(MAX_TRACK_M) })
            : t("junctionsFailed"),
        );
    } finally {
      if (!stale()) setBusy(false);
    }
  };

  return (
    <div className="trip-tool">
      <h3>{t(network === "cycling" ? "junctionsCycling" : "junctionsHiking")}</h3>
      <form
        className="trip-row"
        onSubmit={(e) => {
          e.preventDefault();
          void plan();
        }}
      >
        <input
          type="text"
          className="grow"
          value={text}
          aria-label={t("junctionsNumbers")}
          // a sequence of numbers, in the order of the route
          dir="ltr"
          placeholder={t("junctionsPlaceholder")}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="action" disabled={busy}>
          <Icon name="directions" size={16} />
          <span>{busy ? t("routing") : t("junctionsPlan")}</span>
        </button>
      </form>
      <p className="hint">{t("junctionsHint")}</p>
      {error ? <p className="status error">{error}</p> : null}
    </div>
  );
}

/** Starts an Outing around this walk or bike trip (it is the Tour): ways there and back. */
function PlanOuting({ mode }: { mode: StreetMode }) {
  const { outing } = useAppState();
  const dispatch = useDispatch();
  if (mode === "auto" || outing) return null;
  return (
    <div className="trip-tool">
      <h3>{t("outingPlan")}</h3>
      <p className="hint">{t("outingPlanHint")}</p>
      <div className="trip-row">
        {(["transit", "car"] as const).map((approach) => (
          <button
            key={approach}
            type="button"
            className="action"
            onClick={() => dispatch({ type: "setOuting", outing: { approach } })}
          >
            <Icon name={approach === "transit" ? "transit" : "car"} size={16} />
            <span>{t(approach === "transit" ? "outingByTransit" : "outingByCar")}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Outings, round trips, a fair place to meet and following a GPX file, for street modes. */
/** `shown`: false while the card is closed (it stays mounted so its state survives). */
export function TripTools({
  mode,
  options,
  shown = true,
}: {
  mode: StreetMode;
  options: RouteOptions;
  shown?: boolean;
}) {
  return (
    <div className="trip-tools">
      <PlanOuting mode={mode} />
      <RoundTrip mode={mode} />
      {/* a junction trip is routed without the check for steps a wheelchair route gets */}
      {mode === "bicycle" || (mode === "pedestrian" && !options.wheelchair) ? (
        <JunctionRoute mode={mode} options={options} />
      ) : null}
      <MeetingPoint mode={mode} options={options} shown={shown} />
      <FollowTrack />
    </div>
  );
}
