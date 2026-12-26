import { formatTime } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { useZoneAt } from "../lib/zone.ts";
import { type AppState, useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { followedRides } from "./following.ts";
import { optionsQuery, planUrl, type TransitItinerary } from "./motis.ts";

type Followed = NonNullable<AppState["following"]>;

/** So long after it should have ended a trip is not offered any more. */
export const OVER_MS = 3 * 3_600_000;

/** The trip somebody is on: a phone forgets a page that isn't looked at. */
export function useFollowedTrip() {
  return useStored<Followed | null>("following", null);
}

/** Sets out on a connection (not on one without a vehicle: a shared bike the whole way). */
export function FollowTrip({ trip }: { trip: TransitItinerary }) {
  const { waypoints, transitTime, options } = useAppState();
  const dispatch = useDispatch();
  const [from, to] = [waypoints[0]?.lngLat, waypoints.at(-1)?.lngLat];
  // part of the trial that has to be switched on, as the chances are
  if (!options.chances || !from || !to || !followedRides(trip)) return null;
  const plan = { from, to, ...transitTime, ...optionsQuery(options), chances: true };
  return (
    <button
      type="button"
      className="action primary"
      onClick={() =>
        dispatch({ type: "followTrip", trip, query: planUrl(plan).split("?")[1] ?? "" })
      }
    >
      <Icon name="navigation" size={18} />
      {t("followStart")}
    </button>
  );
}

/** On the home screen: back to the trip that runs. */
export function ResumeTrip() {
  const [followed] = useFollowedTrip();
  const dispatch = useDispatch();
  const zoneAt = useZoneAt();
  if (!followed || followed.trip.end + OVER_MS < Date.now()) return null;
  const { end, legs } = followed.trip;
  const last = legs.findLast((l) => l.kind === "transit");
  if (!last) return null;
  return (
    // (as the parked car: also on phones)
    <section className="place-list parked-car">
      <ul>
        <li>
          <button
            type="button"
            className="list-item"
            onClick={() => dispatch({ type: "followTrip", ...followed })}
          >
            <Icon name="transit" />
            <span>
              <span className="result-name">{t("followResume")}</span>
              <span className="result-address">
                {last.to.name} · {formatTime(end, zoneAt(last.to.lngLat))}
              </span>
            </span>
          </button>
        </li>
      </ul>
    </section>
  );
}
