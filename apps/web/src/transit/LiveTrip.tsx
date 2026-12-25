import { useEffect, useRef, useState } from "react";
import { useRefreshRoute } from "../directions/RefreshRoute.tsx";
import { formatTime } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { Icon } from "../ui/Icon.tsx";
import {
  type Change,
  changesSince,
  type Failure,
  failureOf,
  refreshMs,
  refreshTrip,
  runsToAsk,
} from "./live.ts";
import type { TransitItinerary, TransitLeg } from "./motis.ts";
import { trackLabel } from "./TransitPanel.tsx";
import "./liveTrip.css";

/** What is known of a connection since it was found. */
export interface Live {
  trip: TransitItinerary;
  /** When its times were last known, epoch ms. */
  at: number;
  /** The last try, also one that failed. */
  askedAt: number;
  failed: boolean;
}

/** Before the first answer. */
export const asFound = (trip: TransitItinerary, at: number): Live => ({
  ...{ trip, at, askedAt: at, failed: false },
});

/**
 * Keeps the open connection up to date while the page is visible: about one small request a
 * minute for each ride still to come. `foundAt`: when it was searched for. The answers are by
 * connection, for the list too: one that was open before keeps what is known of it.
 */
export function useLiveTrips(open: TransitItinerary | undefined, foundAt: number) {
  const [known, setKnown] = useState<ReadonlyMap<TransitItinerary, Live>>(new Map());
  const latest = useRef(known);
  latest.current = known;
  const [attempt, setAttempt] = useState(0);
  const lastAttempt = useRef(0);

  useEffect(() => {
    if (!open) return;
    const again = attempt !== lastAttempt.current;
    lastAttempt.current = attempt;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    const load = async (force: boolean) => {
      clearTimeout(timer);
      if (document.hidden || busy) return;
      const { trip, at, askedAt } = latest.current.get(open) ?? asFound(open, foundAt);
      const now = Date.now();
      if (!runsToAsk(trip, now, at).length) return;
      const due = askedAt + refreshMs(trip, now) - now;
      if (due > 0 && !force) {
        timer = setTimeout(load, due, false);
        return;
      }
      busy = true;
      const next = await refreshTrip(trip, now, at, controller.signal);
      busy = false;
      if (controller.signal.aborted) return;
      const live = { ...next, at: next.failed ? at : now, askedAt: now };
      latest.current = new Map(latest.current).set(open, live);
      setKnown(latest.current);
      timer = setTimeout(load, refreshMs(next.trip, now), false);
    };
    const onVisible = () => void load(false);
    void load(again);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [open, foundAt, attempt]);

  return { known, retry: () => setAttempt((n) => n + 1) };
}

const nameOf = (leg: TransitLeg) => leg.line ?? leg.headsign ?? leg.to.name;

/** Why the trip doesn't work any more. */
export function FailureText({ failure }: { failure: Failure }) {
  const zoneAt = useZoneAt();
  const { leg, why, ready } = failure;
  const line = nameOf(leg);
  if (why === "cancelled") return t("tripRideCancelled", { line, stop: leg.from.name });
  if (why === "skipped")
    return t("tripStopSkipped", { line, stop: (leg.from.cancelled ? leg.from : leg.to).name });
  const zone = zoneAt(leg.from.lngLat);
  return t("tripChangeFails", {
    line,
    stop: leg.from.name,
    time: formatTime(leg.start, zone),
    ready: formatTime(ready ?? leg.start, zone),
  });
}

function ChangeText({ change }: { change: Change }) {
  const zoneAt = useZoneAt();
  const { leg } = change;
  const line = nameOf(leg);
  if (change.kind === "platform") {
    const { track, was } = change;
    const platform = trackLabel(track, leg.vehicle);
    return was
      ? t("tripPlatformChanged", { line, platform, was: trackLabel(was, leg.vehicle) })
      : t("tripPlatform", { line, platform });
  }
  const arrival = change.kind === "arrival";
  const zone = zoneAt((arrival ? leg.to : leg.from).lngLat);
  const times = { time: formatTime(change.at, zone), was: formatTime(change.was, zone) };
  return arrival
    ? t("tripArrivalChanged", times)
    : t("tripDepartureChanged", { line, stop: leg.from.name, ...times });
}

/** `toStop`: it leads to the next stop on the way, not to the destination. */
function WayOnText({ trip, toStop }: { trip: TransitItinerary; toStop: boolean }) {
  const zoneAt = useZoneAt();
  const first = trip.legs.find((l) => l.kind === "transit");
  const last = trip.legs.at(-1);
  if (!first || !last) return null;
  return t(toStop ? "tripGoOnToStop" : "tripGoOnWith", {
    line: nameOf(first),
    time: formatTime(first.start, zoneAt(first.from.lngLat)),
    arrival: formatTime(trip.end, zoneAt(last.to.lngLat)),
  });
}

/** Above the open connection: what changed since it was found, and how old its times are. */
export function LiveStatus({
  found,
  live: { trip, at, askedAt, failed },
  retry,
}: {
  found: TransitItinerary;
  live: Live;
  retry: () => void;
}) {
  const { refresh } = useRefreshRoute();
  const rides = trip.legs.filter((l) => l.kind === "transit");
  if (!rides.length) return null;
  const failure = failureOf(trip);
  const last = trip.sections?.at(-1);
  const changes = changesSince(found, trip, askedAt);
  const live = rides.filter((l) => l.realTime).length;
  const time = formatTime(at);
  return (
    <div className="live-trip">
      {/* read out when something changes, not once a minute for the new time below */}
      <div role="status">
        {failure ? (
          <p className="trip-fails">
            <Icon name="warning" size={18} />
            <span>
              <strong>
                <FailureText failure={failure} />
              </strong>{" "}
              {failure.wayOn ? (
                <WayOnText trip={failure.wayOn} toStop={!!last && failure.index < last.from} />
              ) : null}
            </span>
          </p>
        ) : null}
        {changes.length ? (
          <ul>
            {changes.map((change) => (
              <li key={`${change.kind}-${change.leg.run?.id}`}>
                <ChangeText change={change} />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {failure ? (
        <button type="button" className="link-button" onClick={refresh}>
          {t("tripSearchAgain")}
        </button>
      ) : null}
      <p className={failed ? "delay small" : "muted small"}>
        {failed ? (
          <>
            {t("tripStale", { time })}{" "}
            <button type="button" className="link-button" onClick={retry}>
              {t("tryAgain")}
            </button>
          </>
        ) : (
          t(live === rides.length ? "tripLive" : live ? "tripPartlyLive" : "tripNotLive", { time })
        )}
      </p>
    </div>
  );
}
