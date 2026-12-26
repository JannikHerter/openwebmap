/** Keep the renderer's public surface small. Exporting the whole namespace from the lazy
 * import keeps unused controls, events and helpers in every first map download. */
export {
  addProtocol,
  GeolocateControl,
  getGlobalDispatcher,
  getWorkerCount,
  Map,
  MapMouseEvent,
  Marker,
  NavigationControl,
  Popup,
  removeProtocol,
  ScaleControl,
  setMaxParallelImageRequests,
  setWorkerCount,
  setWorkerUrl,
} from "maplibre-gl";
