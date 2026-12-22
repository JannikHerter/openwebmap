declare module "maplibre-gl/dist/maplibre-gl-worker.mjs" {
  import type { WorkerGlobalScopeInterface } from "maplibre-gl";

  const MapWorker: new (scope: typeof globalThis) => WorkerGlobalScopeInterface["worker"];
  export default MapWorker;
}
