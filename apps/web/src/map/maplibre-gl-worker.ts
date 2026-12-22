import { unpackFlowShapes } from "@openwebmap/shared/polyline";
import type { WorkerGlobalScopeInterface } from "maplibre-gl";
import MapWorker from "maplibre-gl/dist/maplibre-gl-worker.mjs";
import { joinFlow } from "../traffic/flow.ts";
import { LOAD_DATA, type PackedFlow } from "../traffic/flowTransfer.ts";

// MapLibre's worker entry installs self.worker. Use its message-handler extension
// point to unpack flow before MapLibre indexes it, with exactly the same join, order,
// tiling and hit testing as a normal GeoJSONSource.
const { actor } = (self as unknown as WorkerGlobalScopeInterface).worker ?? new MapWorker(self);
const original = actor.messageHandlers[LOAD_DATA];
if (original)
  actor.registerMessageHandler(LOAD_DATA, (map, params, abort) => {
    if (params.source === "owm-flow" && params.data && "packed" in params.data) {
      const raw = params.data.packed as PackedFlow;
      params.data = joinFlow(unpackFlowShapes(JSON.parse(raw.shapes)), JSON.parse(raw.speeds));
    }
    return original(map, params, abort);
  });
