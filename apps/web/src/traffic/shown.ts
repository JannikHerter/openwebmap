import { useViewingLive } from "../live/LiveShare.tsx";
import { useMapLayers } from "../map/layers.ts";
import { useSky } from "../sky/table.ts";
import { tripShown, useAppState, useDispatch } from "../state.tsx";

/**
 * Whether the live traffic is on the map, and how to switch it. Not together with sun and shade:
 * its green ("free") looks like "behind trees" and its yellow like "sun", on the same streets.
 * Switching sun and shade off brings it back, asking for the traffic ends sun and shade.
 */
export function useTraffic() {
  const state = useAppState();
  const { trafficVisible, view, mode } = state;
  const dispatch = useDispatch();
  const [layers, setLayers] = useMapLayers();
  const watchingLive = useViewingLive();
  const table = useSky(false);
  // by bike, on foot or by public transport road traffic is beside the point (and its green
  // blended into a bike isochrone)
  const unmotorised =
    mode !== "auto" && (tripShown(state) || view === "navigating" || view === "reach");
  const possible = !unmotorised && !watchingLive;
  // (sun and shade draws nothing while navigating, and nothing until its table is here)
  const skyOn = layers.sky && view !== "navigating";
  const sky = skyOn && typeof table === "object";
  const hidden = possible && sky;
  return {
    /** What its buttons say. */
    on: trafficVisible && !hidden,
    drawn: trafficVisible && possible && !sky,
    /** Only sun and shade keeps it off the map: that layer says so. */
    hiddenBySky: trafficVisible && hidden,
    show: (visible: boolean) => {
      dispatch({ type: "setTrafficVisible", visible });
      // also while the table is on its way: else it would take the traffic away again
      if (visible && possible && skyOn && table !== "none" && table !== "failed")
        setLayers({ sky: false });
    },
  };
}
