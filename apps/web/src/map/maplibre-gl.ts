/** Keep the renderer's public surface small. Exporting the whole namespace from the lazy
 * import keeps unused controls, events and helpers in every first map download. */
export {
  addProtocol,
  GeolocateControl,
  getGlobalDispatcher,
  getWorkerCount,
  LngLat,
  Map,
  MapMouseEvent,
  type MapOptions,
  Marker,
  NavigationControl,
  Popup,
  removeProtocol,
  ScaleControl,
  setMaxParallelImageRequests,
  setWorkerCount,
  setWorkerUrl,
} from "maplibre-gl";

import { installShading } from "./shading.ts";

export { shaded } from "./shading.ts";

// Keep this import outside MapLibre's own dependencies. Otherwise the bundler
// can put the preload helper in the renderer and make search wait for it.
let loading: Promise<void> | undefined;
export function loadShading() {
  loading ??= import("../../shading3d.ts").then(
    ({ light }) => installShading(light),
    () => installShading(),
  );
  return loading;
}
