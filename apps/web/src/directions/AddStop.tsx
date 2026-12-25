import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { withStop } from "./alongRoute.ts";
import { MAX_WAYPOINTS, maxStops } from "./order.ts";

interface AddStop {
  /** The trip takes no more stops. */
  full: boolean;
  add: () => void;
}

/**
 * Makes the place of a card opened over a planned trip a stop of it. Not for public transport,
 * which goes from start to destination only.
 */
export function useAddStop(place: Place | undefined): AddStop | undefined {
  const { overTrip, waypoints, mode, rentals, routes, selectedRoute } = useAppState();
  const dispatch = useDispatch();
  if (!place || !overTrip || mode === "transit" || rentals || waypoints.includes(null))
    return undefined;
  return {
    full: waypoints.length >= MAX_WAYPOINTS,
    add: () =>
      dispatch({
        type: "addCardStop",
        waypoints: withStop(waypoints, place, routes[selectedRoute]?.shape),
      }),
  };
}

export function AddStopButton({ full, add }: AddStop) {
  return (
    <button
      type="button"
      className="action primary"
      disabled={full}
      title={full ? maxStops() : undefined}
      onClick={add}
    >
      <Icon name="plus" />
      <span>{t("addStop")}</span>
    </button>
  );
}
