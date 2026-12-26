import { t } from "../lib/i18n.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { followedRides, liveOf } from "./following.ts";
import { optionsQuery, planUrl, type TransitItinerary } from "./motis.ts";

/** Sets out on a connection (not on one without a vehicle: a shared bike the whole way). */
export function FollowTrip({ trip }: { trip: TransitItinerary }) {
  const { waypoints, transitTime, options } = useAppState();
  const dispatch = useDispatch();
  const [from, to] = [waypoints[0]?.lngLat, waypoints.at(-1)?.lngLat];
  // part of the trial that has to be switched on, as the chances are
  if (!options.chances || !from || !to || !followedRides(trip)) return null;
  const { longWalk = false } = trip;
  const plan = { from, to, ...transitTime, ...optionsQuery(options), longWalk, chances: true };
  return (
    <button
      type="button"
      className="action primary"
      onClick={() =>
        dispatch({
          ...{ type: "followTrip", trip, live: liveOf(trip, Date.now()) },
          query: planUrl(plan).split("?")[1] ?? "",
        })
      }
    >
      <Icon name="navigation" size={18} />
      {t("followStart")}
    </button>
  );
}
