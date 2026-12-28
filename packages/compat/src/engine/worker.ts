import MapWorker from "maplibre-gl/dist/maplibre-gl-worker.mjs";

// MapLibre's worker entry starts itself when it is a module worker of its own
const scope = self as unknown as { worker?: unknown };
scope.worker ??= new MapWorker(self);
