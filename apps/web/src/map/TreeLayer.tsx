import { useEffect, useState } from "react";
import { fetchPatiently, withTimeout } from "../lib/http.ts";
import { useDark } from "../lib/theme.ts";
import { useMap } from "./MapView.tsx";
import { isLite, useMapDetail } from "./renderer.ts";
import { ABOVE_TREES, TREE_SOURCE, TREE_TILES, treeLayers } from "./trees.ts";

/** Whether this server has the tiles: one whose data is older than them has none, and no trees. */
let asked: Promise<boolean> | undefined;
function haveTiles(): Promise<boolean> {
  asked ??= fetchPatiently(TREE_TILES, { method: "HEAD", signal: withTimeout() }).then(
    (res) => {
      if (!res.ok && res.status !== 404) asked = undefined;
      return res.ok;
    },
    () => {
      // offline, or a server that is busy: the next look at the trees asks again
      asked = undefined;
      return false;
    },
  );
  return asked;
}

/** The mapped trees, mounted while the map is tilted and at least at zoom `from` (App.tsx `Trees`). */
export function TreeLayer({ from }: { from: number }) {
  const map = useMap();
  const dark = useDark();
  const [detail] = useMapDetail();
  const [here, setHere] = useState(false);
  const shown = !!map && !isLite(detail, map.getCanvas());
  useEffect(() => {
    if (!shown) return;
    let left = false;
    haveTiles().then((ok) => !left && setHere(ok));
    return () => {
      left = true;
    };
  }, [shown]);

  useEffect(() => {
    if (!map || !shown || !here) return;
    const layers = treeLayers(dark, from);
    const draw = () => {
      const order = map.getLayersOrder();
      const above = order.indexOf(ABOVE_TREES);
      if (above < 0) return;
      if (!map.getSource(TREE_SOURCE))
        map.addSource(TREE_SOURCE, {
          type: "vector",
          url: `pmtiles://${window.location.origin}${TREE_TILES}`,
        });
      for (const layer of layers) {
        const at = order.indexOf(layer.id);
        if (at < 0) map.addLayer(layer, ABOVE_TREES);
        else if (at > above) map.moveLayer(layer.id, ABOVE_TREES);
      }
    };
    draw();
    // (again after a style swap, which puts our layers right below the labels or drops them)
    map.on("styledata", draw);
    return () => {
      map.off("styledata", draw);
      for (const { id } of layers) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(TREE_SOURCE)) map.removeSource(TREE_SOURCE);
    };
  }, [map, shown, here, dark, from]);
  return null;
}
