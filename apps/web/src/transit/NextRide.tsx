import { useRef } from "react";
import { formatTime } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import type { AppState } from "../state.tsx";
import { walkedTrip } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { FailureText, useLiveTrips, WayOnText } from "./LiveTrip.tsx";
import { trackLabel, VEHICLE_ICON } from "./TransitPanel.tsx";
import { rideToCatch } from "./walk.ts";
import "./walkLeg.css";

/**
 * While a walk of a connection is walked: the ride it leads to, as it runs now, and whether they
 * get there in time. `remainingS`: to the stop, unknown while there is no way to it.
 */
export function NextRide({
  state,
  remainingS,
  arrived,
}: {
  state: AppState;
  remainingS: number | undefined;
  arrived: boolean;
}) {
  const zoneAt = useZoneAt();
  const found = walkedTrip(state);
  const { known } = useLiveTrips(found, state.transitRequestedAt);
  const now = Date.now();
  // who got there in time is not late any more while they wait
  const there = useRef<number | undefined>(undefined);
  if (arrived) there.current ??= now;
  const at =
    there.current ?? (remainingS === undefined ? undefined : now + Math.max(0, remainingS) * 1000);
  const trip = found && (known.get(found)?.trip ?? found);
  const ride = trip && state.walk && rideToCatch(trip, state.walk.leg, at ?? 0);
  if (!ride) return null;
  const { leg, spareMin, why, wayOn } = ride;
  const { track } = leg.from;
  const waitMin = Math.floor((leg.start - now) / 60_000);
  return (
    <div className={why ? "nav-traffic next-ride" : "next-ride"}>
      <Icon name={why ? "warning" : VEHICLE_ICON[leg.vehicle ?? "train"]} size={18} />
      <div>
        <strong>
          <bdi>{leg.line ?? leg.headsign}</bdi> · {formatTime(leg.start, zoneAt(leg.from.lngLat))}
        </strong>
        {track ? ` · ${trackLabel(track, leg.vehicle)}` : null}
        <div>
          {why === "missed" ? (
            t("catchLate", { min: -spareMin })
          ) : why ? (
            <FailureText failure={{ index: 0, leg, why }} />
          ) : at === undefined ? null : arrived ? (
            waitMin >= 0 ? (
              t("inMinutes", { min: waitMin })
            ) : null
          ) : spareMin ? (
            t("catchSpare", { min: spareMin })
          ) : (
            t("catchTight")
          )}{" "}
          {wayOn ? <WayOnText trip={wayOn} /> : null}
        </div>
      </div>
    </div>
  );
}
