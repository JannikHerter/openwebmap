import { useEffect, useRef, useState } from "react";
import type { Route } from "../directions/valhalla.ts";
import { formatDuration, formatTime } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { failureOf } from "../lib/http.ts";
import { t, tn } from "../lib/i18n.ts";
import { zoneAt } from "../lib/zone.ts";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { parkedPlace, readParked } from "./parked.ts";
import { PARKING_SOURCES } from "./parking.ts";
import { type Approach, approach, type ParkWalk, parkWalk } from "./parkWalk.ts";

function Offer({ row, choose }: { row: ParkWalk; choose: () => void }) {
  const { place, driveS, walkS, site, usual, height, at } = row;
  // Add the minutes people see. Ranking and the arrival clock still use seconds.
  const minutes = (s: number) => Math.max(1, Math.round(s / 60));
  const tags = place.tags ?? {};
  const fee =
    tags["fee:conditional"] || tags["charge:conditional"]
      ? undefined
      : tags.charge ||
        (tags.fee === "yes" ? t("parkPaid") : tags.fee === "no" ? t("fareFree") : undefined);
  return (
    <article>
      <strong>
        <bdi>{place.name}</bdi>
      </strong>
      <p>
        {t("parkTotal", {
          total: formatDuration(60 * (minutes(driveS) + minutes(walkS))),
          drive: formatDuration(driveS),
          walk: formatDuration(walkS),
        })}
      </p>
      <div>
        {fee ?? t("parkFeeUnknown")} · {tags.opening_hours ?? t("parkHoursUnknown")}{" "}
        {height !== undefined ? ` · ↕ ${height} m` : null}
      </div>
      <div>
        {t("parkingLive")} ·{" "}
        {site?.open === false
          ? t("closedNow")
          : site?.full || site?.free === 0
            ? t("parkingFull")
            : site?.free != null
              ? tn("parkingFree", site.free)
              : t("surfaceUnknown")}
      </div>
      {usual !== undefined ? (
        <div>
          {t("parkingUsualAt", { hour: formatTime(at, zoneAt(place.lngLat)), pct: `${usual}%` })}
        </div>
      ) : null}
      {site ? (
        <div className="small muted">
          <LicensedText
            text={[site.publisher, PARKING_SOURCES[site.source]].filter(Boolean).join(", ")}
          />
        </div>
      ) : null}
      <footer>
        <button type="button" className="action" onClick={choose}>
          {t("parkDrive")}
        </button>
      </footer>
    </article>
  );
}

export function DestinationParking({
  route,
  stayS = 0,
  here,
  arrived = false,
}: {
  route: Pick<Route, "shape" | "maneuvers" | "departAt" | "costing">;
  stayS?: number;
  here?: LngLat;
  arrived?: boolean;
}) {
  const { waypoints, transitTime, options } = useAppState();
  const dispatch = useDispatch();
  const destination = waypoints.at(-1);
  const [trip, setTrip] = useState<Approach>();
  const [answer, setAnswer] = useState<ParkWalk[] | "searchError" | "tooManyRequests">();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!trip || !destination) return;
    const controller = new AbortController();
    const { signal } = controller;
    parkWalk(trip, destination.lngLat, options, signal).then(
      (rows) => {
        if (!signal.aborted) setAnswer(rows);
      },
      (err) => {
        if (!signal.aborted)
          setAnswer(failureOf(err) === "too-many" ? "tooManyRequests" : "searchError");
      },
    );
    return () => controller.abort();
  }, [trip, destination, options]);
  if (!destination || route.costing !== "auto" || options.vehicle !== "car") return null;
  const onward = destination.onward;
  function plan(to: Place, walkS: number) {
    if (here) {
      dispatch({ type: "stopNavigation" });
      dispatch({ type: "setTransitTime", time: { arriveBy: false } });
      dispatch({
        type: "openDirections",
        from: { id: "my-location", name: t("myLocation"), lngLat: here, isMyLocation: true },
        to,
      });
    } else {
      if (transitTime.arriveBy && transitTime.time !== undefined)
        dispatch({
          type: "setTransitTime",
          time: { arriveBy: true, time: transitTime.time - Math.round(walkS * 1000) },
        });
      dispatch({ type: "setWaypoints", waypoints: [...waypoints.slice(0, -1), to] });
    }
  }
  if (onward) {
    if (here)
      return arrived ? (
        <button
          type="button"
          className="action"
          onClick={() => {
            const spot = readParked();
            dispatch({ type: "stopNavigation" });
            dispatch({ type: "setTransitTime", time: { arriveBy: false } });
            dispatch({
              type: "openDirections",
              // This is the current location. Keep it out of the share link.
              from: {
                ...parkedPlace(spot ?? { lngLat: here, at: new Date().toISOString() }),
                isMyLocation: true,
              },
              to: onward.destination,
            });
            dispatch({ type: "setMode", mode: "pedestrian" });
          }}
        >
          <Icon name="walk" />
          {t("walk")}
        </button>
      ) : null;
    return (
      <div>
        <strong>
          {t("parkOnward", { name: onward.destination.name, walk: formatDuration(onward.walkS) })}
        </strong>{" "}
        <button
          className="link-button"
          type="button"
          onClick={() => plan(onward.destination, -onward.walkS)}
        >
          {t("parkDirect")}
        </button>
      </div>
    );
  }
  if (destination.category === "amenity=parking") return null;
  return (
    <>
      <button
        className={here ? "icon-button accent" : "action"}
        type="button"
        aria-label={t("parkNear")}
        title={t("parkNear")}
        aria-haspopup="dialog"
        onClick={() => {
          setTrip(
            here
              ? { from: here, beforeS: 0 }
              : approach(route, stayS, transitTime.arriveBy ? transitTime.time : undefined),
          );
          dialog.current?.showModal();
        }}
      >
        <Icon name="parking" />
        {here ? null : t("parkNear")}
      </button>
      <dialog
        ref={dialog}
        className="drive-search"
        aria-labelledby="park-title"
        onClose={() => {
          setTrip(undefined);
          setAnswer(undefined);
        }}
      >
        <header>
          <h2 id="park-title">{t("parkNear")}</h2>
          <button className="link-button" type="button" onClick={() => dialog.current?.close()}>
            {t("close")}
          </button>
        </header>
        <p className="small muted">{t("parkCheck")}</p>
        {Array.isArray(answer) && answer.length ? (
          answer.map((row) => (
            <Offer
              key={row.place.id}
              row={row}
              choose={() =>
                plan({ ...row.place, onward: { destination, walkS: row.walkS } }, row.walkS)
              }
            />
          ))
        ) : (
          <p role="status">
            {t(!answer ? "loading" : Array.isArray(answer) ? "parkNone" : answer)}
          </p>
        )}
      </dialog>
    </>
  );
}
