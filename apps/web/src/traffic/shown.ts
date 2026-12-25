import { useMapLayers } from "../map/layers.ts";
import { useAppState, useDispatch } from "../state.tsx";

/**
 * Whether the live traffic is on the map, and how to switch it. Not together with sun and shade:
 * its green ("free") looks like "behind trees" and its yellow like "sun", on the same streets.
 * Switching sun and shade off brings it back, switching it on ends sun and shade.
 */
export function useTrafficShown(): [boolean, (show: boolean) => void] {
  const { trafficVisible, view } = useAppState();
  const dispatch = useDispatch();
  const [layers, setLayers] = useMapLayers();
  // (SkyLayer draws nothing while navigating)
  const sky = layers.sky && view !== "navigating";
  return [
    trafficVisible && !sky,
    (show) => {
      dispatch({ type: "setTrafficVisible", visible: show });
      if (show && sky) setLayers({ sky: false });
    },
  ];
}
