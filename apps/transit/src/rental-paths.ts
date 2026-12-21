import type { Pickup, ReturnStation } from "./gbfs/types.ts";
import type { MotisStop } from "./motis.ts";
import type { Reach, TreePaths } from "./tree.ts";
import { expansionMinutes, type Valhalla } from "./valhalla.ts";

type Target = MotisStop | ReturnStation;
interface Paths {
  tree: TreePaths;
  reaches: (Reach | undefined)[];
}

/** Only legs between two public points. Neither end can be a trip endpoint. */
export type RentalPaths = (
  origin: Pickup | ReturnStation,
  costing: "pedestrian" | "bicycle",
  maxS: number,
  reverse: boolean,
  targets: Target[],
) => Promise<Paths | undefined>;

const MAX_BYTES = 6 * 1024 * 1024;
const MAX_ENTRY = 768 * 1024;
const MAX_ENTRIES = 256;
const TTL_MS = 30_000;

/** One row per target: exact lat, lon, edge (-1 if unreachable), fraction, seconds, metres, snap. */
const ROW = 7;
interface Entry {
  tree: TreePaths;
  rows: Float64Array;
  bytes: number;
  until: number;
}

/** Keep the original precision, including for the shape used to check geofences. */
function compact({ tree, reaches }: Paths, targets: Target[]): Entry | undefined {
  const subset = tree.subset(
    reaches,
    MAX_ENTRY - targets.length * ROW * Float64Array.BYTES_PER_ELEMENT,
  );
  if (!subset) return;
  const rows = new Float64Array(targets.length * ROW);
  targets.forEach((p, i) => {
    const r = reaches[i];
    rows[i * ROW] = p.lat;
    rows[i * ROW + 1] = p.lon;
    if (r)
      rows.set(
        [subset.index.get(r.edge) as number, r.frac, r.timeS, r.distM, r.snapM],
        i * ROW + 2,
      );
    else rows[i * ROW + 2] = -1;
  });
  return {
    tree: subset.tree,
    rows,
    bytes: subset.bytes + rows.byteLength,
    until: performance.now() + TTL_MS,
  };
}

function read({ rows, tree }: Entry, targets: Target[]): Paths | undefined {
  if (rows.length !== targets.length * ROW) return;
  const reaches = [];
  for (const [i, p] of targets.entries()) {
    const k = i * ROW;
    if (rows[k] !== p.lat || rows[k + 1] !== p.lon) return;
    const edge = rows[k + 2] as number;
    reaches.push(
      edge < 0
        ? undefined
        : {
            edge,
            frac: rows[k + 3] as number,
            timeS: rows[k + 4] as number,
            distM: rows[k + 5] as number,
            snapM: rows[k + 6] as number,
          },
    );
  }
  return { tree, reaches };
}

async function graphId(v: Valhalla, signal?: AbortSignal): Promise<string | undefined> {
  const timeout = AbortSignal.timeout(250);
  try {
    const status = await v.status(signal ? AbortSignal.any([signal, timeout]) : timeout);
    const id = status.tileset_last_modified;
    const version = "version" in status && status.version;
    if (typeof version !== "string" || !version || version.length > 64) return;
    if (id && id > 0 && Number.isSafeInteger(id)) return `${version}/${id}`;
  } catch {
    // Unknown graph: use fresh trees as usual.
  }
  return undefined;
}

/** One cache per planner. Reuse only untimed Valhalla work, never decisions about a ride. */
export class RentalPathCache {
  private readonly valhalla: Valhalla;
  private readonly entries = new Map<string, Entry>();
  private bytes = 0;

  constructor(valhalla: Valhalla) {
    this.valhalla = valhalla;
  }

  forPlan(signal?: AbortSignal): RentalPaths {
    const v = this.valhalla;
    // At most one status request, and none when no public paths are needed.
    let graph: Promise<string | undefined> | undefined;
    return async (p, costing, maxS, reverse, targets) => {
      signal?.throwIfAborted();
      if (!targets.length) return undefined;
      graph ??= graphId(v, signal);
      const [id, placements] = await Promise.all([graph, v.placements(p, signal)]);
      signal?.throwIfAborted();
      // Re-check placement even on a hit. For tunnels/ferries the fallback depends on
      // Valhalla's response, so always try the placements in full.
      const key =
        id && placements.length === 1 && !placements[0]
          ? JSON.stringify([
              id,
              p.lat,
              p.lon,
              costing,
              v.costingOptions(costing),
              v.walkSpeed,
              expansionMinutes(maxS),
              reverse,
            ])
          : undefined;
      if (key) {
        const entry = this.entries.get(key);
        const hit = entry && entry.until > performance.now() && read(entry, targets);
        if (hit) return hit;
      }
      const tree = await v.expansion(p, costing, maxS, reverse, signal, placements);
      if (!tree) return undefined;
      signal?.throwIfAborted();
      const paths = { tree, reaches: targets.map((t) => tree.snap(t.lat, t.lon)) };
      const entry = key && compact(paths, targets);
      if (!key || !entry) return paths;
      this.remove(key);
      this.entries.set(key, entry);
      this.bytes += entry.bytes;
      while (this.bytes > MAX_BYTES || this.entries.size > MAX_ENTRIES)
        this.remove(this.entries.keys().next().value as string);
      // Let the big tree go even on the first plan, before MOTIS chooses the legs.
      return read(entry, targets) ?? paths;
    };
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.bytes -= entry.bytes;
    }
  }
}
