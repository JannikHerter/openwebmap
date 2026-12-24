import { packSpeeds, sortSpeeds } from "../../../../apps/traffic/src/edge-speeds.ts";
import { LiveTrafficWriter } from "../../../../apps/traffic/src/live-traffic.ts";
import { type Graph, lonLat } from "../world/roads.ts";
import { placeOn } from "../world/router.ts";
import type { Live } from "./questions.ts";
import type { Real } from "./real.ts";

/** Writes speeds by `Edge.key` into a traffic.tar, as our traffic service does. */
export function writer(tar: string, tiles: string, ids: Map<string, number>) {
  const traffic = new LiveTrafficWriter(tar, tiles);
  traffic.init();
  if (traffic.status.error) throw new Error(traffic.status.error);
  let last = "{}";
  return (speeds: Live) => {
    const now = JSON.stringify(speeds);
    if (now === last) return;
    last = now;
    traffic.apply(
      sortSpeeds(
        packSpeeds(
          new Map(
            Object.entries(speeds).map(([key, speedKph]) => [
              ids.get(key) as number,
              { speedKph, closed: speedKph === 0, origin: "compare" },
            ]),
          ),
        ),
      ),
    );
  };
}

/** Finds the graph's edges in the real one: by `/locate` in the middle of each. */
export async function idsIn(real: Real, graph: Pick<Graph, "edges">): Promise<Map<string, number>> {
  const ids = new Map<string, number>();
  for (const costing of ["auto", "pedestrian"])
    for (const edge of graph.edges) {
      if (ids.has(edge.key) || !(costing === "auto" ? edge.car : edge.foot)) continue;
      const [lon, lat] = lonLat(placeOn(edge.shape, 0.5));
      const { body } = await real.ask("/locate", {
        locations: [{ lon, lat, radius: 3 }],
        costing,
        verbose: true,
      });
      const found = (body[0]?.edges ?? []).find(
        // biome-ignore lint/suspicious/noExplicitAny: Valhalla's answer
        (e: any) => e.edge_info.way_id === edge.way.id && e.edge.forward === edge.forward,
      );
      if (found) ids.set(edge.key, found.edge_id.value);
      else console.log(`not in the real graph: ${edge.key} for ${costing}`);
    }
  return ids;
}
