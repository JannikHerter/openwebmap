import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { tooManyStops } from "../transit/motis.ts";
import { Icon } from "../ui/Icon.tsx";
import { MAX_WAYPOINTS, withStop } from "./alongRoute.ts";

interface AddStop {
  /** The trip takes no more stops. */
  full: boolean;
  add: () => void;
}

/** Makes the place of a card opened over a planned trip a stop of it. */
export function useAddStop(place: Place | undefined): AddStop | undefined {
  const { overTrip, waypoints, mode, rentals, routes, itineraries, selectedRoute } = useAppState();
  const dispatch = useDispatch();
  if (!place || !overTrip || rentals || waypoints.includes(null)) return undefined;
  const legs = itineraries[selectedRoute]?.legs;
  const shape = legs?.length ? legs.flatMap((l) => l.shape) : routes[selectedRoute]?.shape;
  return {
    full: waypoints.length >= MAX_WAYPOINTS || tooManyStops(mode, [...waypoints, place]),
    add: () =>
      dispatch({
        type: "addCardStop",
        waypoints: withStop(waypoints, place, shape),
      }),
  };
}

export function AddStopButton({ full, add }: AddStop) {
  return (
    <button
      type="button"
      className="action primary"
      disabled={full}
      title={full ? t("maxStops") : undefined}
      onClick={add}
    >
      <Icon name="plus" />
      <span>{t("addStop")}</span>
    </button>
  );
}
