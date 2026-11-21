import { useEffect, useRef, useState } from "react";
import type { RouteOptions, StreetMode } from "../directions/valhalla.ts";
import { parseTrack } from "../lib/exchange.ts";
import { formatDuration } from "../lib/format.ts";
import { type LngLat, lineLength } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { activeTrack, useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { findMeetingPlaces, type MeetingPlace } from "./meeting.ts";
import { roundTripPoints } from "./roundTrip.ts";

const LOOP_KM: Record<StreetMode, number[]> = {
  auto: [25, 50, 100, 200],
  bicycle: [10, 25, 50, 100],
  pedestrian: [3, 5, 10, 20],
};
/** Valhalla's limit for matching a track to the roads (service_limits.trace). */
const MAX_TRACK_M = 195_000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const pin = (lngLat: LngLat, name: string): Place => ({
  id: `pin:${lngLat[0].toFixed(6)},${lngLat[1].toFixed(6)}`,
  name,
  lngLat,
  isPin: true,
});

function RoundTrip({ mode }: { mode: StreetMode }) {
  const { waypoints } = useAppState();
  const dispatch = useDispatch();
  const choices = LOOP_KM[mode];
  const [km, setKm] = useState(choices[1] ?? 10);
  const bearing = useRef(45);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a sensible length for the new mode
  useEffect(() => setKm(choices[1] ?? 10), [mode]);
  const start = waypoints[0];

  const plan = () => {
    if (!start) return;
    bearing.current = (bearing.current + 137) % 360; // a new direction on every click
    const stops = roundTripPoints(start.lngLat, km * 1000, bearing.current);
    dispatch({
      type: "setWaypoints",
      waypoints: [start, ...stops.map((p) => pin(p, t("roundTripPoint"))), start],
    });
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
              {c} km
            </option>
          ))}
        </select>
        <button type="button" className="action" disabled={!start} onClick={plan}>
          <Icon name="directions" size={16} />
          <span>{waypoints.length > 2 ? t("roundTripAnother") : t("roundTripPlan")}</span>
        </button>
      </div>
      {!start ? <p className="hint">{t("roundTripNeedsStart")}</p> : null}
    </div>
  );
}

function MeetingPoint({ mode, options }: { mode: StreetMode; options: RouteOptions }) {
  const { waypoints } = useAppState();
  const dispatch = useDispatch();
  const [status, setStatus] = useState<"idle" | "busy" | "none" | "failed">("idle");
  const [results, setResults] = useState<MeetingPlace[]>([]);
  const request = useRef<AbortController | undefined>(undefined);
  const people = waypoints.filter((w): w is Place => !!w);
  const key = JSON.stringify([people.map((p) => p.lngLat), mode]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the people and mode
  useEffect(() => {
    setResults([]);
    setStatus("idle");
    return () => request.current?.abort();
  }, [key]);

  if (people.length < 2) return null;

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
        setResults(found);
        setStatus(found.length ? "idle" : "none");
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
      {status === "failed" ? <p className="status error">{t("meetingFailed")}</p> : null}
      {results.length ? (
        <ul className="meeting-list">
          {results.map(({ place, timesS }) => (
            <li key={place.id}>
              <button
                type="button"
                className="list-item"
                onClick={() => dispatch({ type: "showPlace", place })}
              >
                <Icon name="cafe" />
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
  const [error, setError] = useState<string>();
  const following = activeTrack(state);

  const load = async (file: File) => {
    setError(undefined);
    if (file.size > MAX_FILE_BYTES) return setError(t("trackInvalid"));
    const track = parseTrack(await file.text());
    const first = track[0];
    const last = track[track.length - 1];
    if (!first || !last || track.length < 2) return setError(t("trackInvalid"));
    if (lineLength(track) > MAX_TRACK_M) return setError(t("trackTooLong"));
    dispatch({
      type: "setTrack",
      track,
      waypoints: [pin(first, t("trackStart")), pin(last, t("trackEnd"))],
    });
  };

  return (
    <div className="trip-tool">
      <h3>{t("trackFollow")}</h3>
      {following ? (
        <div className="trip-row">
          <span className="hint">{t("trackActive")}</span>
          <button
            type="button"
            className="link-button"
            onClick={() => dispatch({ type: "clearTrack" })}
          >
            {t("trackClear")}
          </button>
        </div>
      ) : (
        <button type="button" className="action" onClick={() => input.current?.click()}>
          <Icon name="download" size={16} />
          <span>{t("trackChoose")}</span>
        </button>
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
          if (file) void load(file);
        }}
      />
      {error ? <p className="status error">{error}</p> : null}
    </div>
  );
}

/** Round trips, a fair place to meet and following a GPX file, for street modes. */
export function TripTools({ mode, options }: { mode: StreetMode; options: RouteOptions }) {
  return (
    <details className="route-options trip-tools">
      <summary>{t("tripTools")}</summary>
      <RoundTrip mode={mode} />
      <MeetingPoint mode={mode} options={options} />
      <FollowTrack />
    </details>
  );
}
