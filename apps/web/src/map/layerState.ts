import type { Map as MapLibreMap, MapSourceDataEvent, VectorTileSource } from "maplibre-gl";
import { useCallback, useEffect, useState } from "react";
import { unservedCountry, useCountryAt } from "../lib/region.ts";
import type { LayerState } from "../ui/LayerLegend.tsx";

/** What to look at: a source, the style layers drawn from it, and the zoom they start at. */
export interface DrawnLayer {
  source: string;
  /** Keep this array stable across renders so the tile listeners stay attached. */
  layers: readonly string[];
  from: number;
}

/**
 * Whether anything of the layer is drawn in view. The middle first: a town at zoom 12 has
 * thousands of transit lines, and MapLibre makes an object of each one it finds.
 */
function anythingDrawn(map: MapLibreMap, ids: readonly string[]): boolean {
  const layers = ids.filter((id) => map.getLayer(id));
  if (!layers.length) return false;
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  const middle: [[number, number], [number, number]] = [
    [w / 2 - 50, h / 2 - 50],
    [w / 2 + 50, h / 2 + 50],
  ];
  return (
    map.queryRenderedFeatures(middle, { layers }).length > 0 ||
    map.queryRenderedFeatures({ layers }).length > 0
  );
}

/**
 * The state of a layer made of tiles, for its LayerLegend: undefined while it is drawn in view.
 * And a function that asks for the tiles again. Asks the map once after each move, when it has
 * finished drawing, or earlier as soon as the layer appears.
 */
export function useDrawnState(
  map: MapLibreMap | null,
  { source, layers, from }: DrawnLayer,
  on = true,
): [LayerState | undefined, () => void] {
  const [state, setState] = useState<LayerState | undefined>("loading");
  useEffect(() => {
    if (!map || !on) return;
    let failed = false;
    // an error from before the last move: the next tile that loads ends it
    let stale = false;
    let asked = false;
    let empty = false;
    const show = (next: LayerState | undefined) => {
      asked = true;
      empty = next === "empty";
      setState(next);
    };
    const look = (done: boolean) => {
      if (map.getZoom() < from) return show("zoom");
      if (failed && !stale) return show("failed");
      if (anythingDrawn(map, layers)) {
        failed = false;
        show(undefined);
      } else if (failed) show("failed");
      else if (done) {
        // the source comes with the style: the contour lines' code may still be on its way
        const tiles = map.getSource<VectorTileSource>(source);
        // an archive without its index: that failed, maybe before anybody listened
        if (tiles) show(tiles.url && !tiles.tiles ? "failed" : "empty");
      }
    };
    const moved = () => {
      asked = false;
      stale = true;
      const far = map.getZoom() < from;
      setState((was) => (far ? "zoom" : was === "zoom" ? "loading" : was));
    };
    // tiles that come after all, with something in them? (Drawn before: most likely still, no
    // flash of "loading" at every move)
    const onLoading = (e: MapSourceDataEvent) => {
      if (e.sourceId !== source || (e.tile && !empty)) return;
      // without a tile the whole source starts over ("Try again", for all layers that share it)
      asked = empty = false;
      if (!e.tile) failed = false;
      setState((was) => (was && was !== "zoom" ? "loading" : was));
    };
    const onIdle = () => !asked && look(true);
    const onError = (e: object) => {
      if (!("sourceId" in e) || e.sourceId !== source) return;
      failed = true;
      stale = false;
      look(false);
    };
    const onData = (e: MapSourceDataEvent) => {
      if (!e.tile || e.sourceDataType === "visibility") return;
      if (e.sourceId !== source) {
        // a layer may draw from a second source of its own (the street photos' dots)
        if (empty && layers.some((id) => map.getLayer(id)?.source === e.sourceId)) look(false);
        return;
      }
      if (failed && stale) {
        failed = false;
        asked = false;
      }
      if (!asked && !failed) look(false);
    };
    setState(map.getZoom() < from ? "zoom" : "loading");
    map.on("moveend", moved);
    map.on("idle", onIdle);
    map.on("error", onError);
    map.on("sourcedata", onData);
    map.on("sourcedataloading", onLoading);
    // drawn already, or an idle map that has nothing to draw
    map.triggerRepaint();
    return () => {
      map.off("moveend", moved);
      map.off("idle", onIdle);
      map.off("error", onError);
      map.off("sourcedata", onData);
      map.off("sourcedataloading", onLoading);
    };
  }, [map, on, source, layers, from]);

  const retry = useCallback(() => {
    const tiles = map?.getSource<VectorTileSource>(source);
    // the archive's index too, when that was what failed
    if (tiles?.url) tiles.setUrl(tiles.url);
    else if (tiles?.tiles) tiles.setTiles(tiles.tiles);
  }, [map, source]);

  // nothing there: because there is nothing, or because the country isn't in our data?
  const countryAt = useCountryAt(on && state === "empty");
  const beyond =
    state === "empty" && map && unservedCountry([map.getCenter().toArray()], countryAt);
  return [beyond ? "notHere" : state, retry];
}

/** Changes only at whole zooms, where layers begin and end. */
export function useWholeZoom(map: MapLibreMap | null): number {
  const [zoom, setZoom] = useState(() => Math.floor(map?.getZoom() ?? 0));
  useEffect(() => {
    if (!map) return;
    const update = () => setZoom(Math.floor(map.getZoom()));
    update();
    map.on("zoomend", update);
    return () => {
      map.off("zoomend", update);
    };
  }, [map]);
  return zoom;
}
