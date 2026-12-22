import type { Actor, GeoJSONSource, MessageType, RequestResponseMessageMap } from "maplibre-gl";

export type PackedFlow = { shapes: string; speeds: string };
export const packedFlow = new WeakMap<GeoJSON.GeoJSON, PackedFlow>();

// MapLibre 6 exports MessageType as a type only. Check the wire value on upgrades.
const loadData: `${MessageType.loadData}` = "LD";
export const LOAD_DATA = loadData as MessageType.loadData;

/**
 * GeoJSONSource keeps its data for getData(), style changes and speed diffs. But its
 * actor walks and copies every coordinate to send it to the worker. Send the original
 * compact strings instead. Only wrap this source's end of the shared actor. Tile
 * requests, updates and all GeoJSON we didn't encode stay on the usual path.
 */
export function compactTransfer(source: GeoJSONSource) {
  source.actorPromise = source.actorPromise.then((actor) => {
    const proxy: Actor = Object.create(actor);
    proxy.sendAsync = (message, abort) => {
      if (message.type === LOAD_DATA) {
        const request = message.data as RequestResponseMessageMap[MessageType.loadData][0];
        const packed = request.data && packedFlow.get(request.data);
        if (packed) {
          const payload: GeoJSON.FeatureCollection & { packed: PackedFlow } = {
            type: "FeatureCollection",
            features: [],
            packed,
          };
          request.data = payload;
        }
      }
      return actor.sendAsync(message, abort);
    };
    return proxy;
  });
}
