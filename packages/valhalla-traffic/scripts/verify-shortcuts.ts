// Checks ShortcutIndex against a whole graph: the shortcuts it finds over an edge by walking
// back along the road must be exactly the shortcuts whose recovered edges include that edge.
//
//   node packages/valhalla-traffic/scripts/verify-shortcuts.ts data/valhalla/valhalla_tiles.tar
//
// The lookup relies on how Valhalla builds shortcuts (only through nodes with exactly two
// edges that can form one, shortcutbuilder.cc `CanContract`): run this after a Valhalla
// upgrade and on the first graph of a much larger region. It reads the level 0/1 tiles
// (~0.8 GB for DE+NL+BE+LU) and takes a few minutes; exit status 1 on any difference.
//
// Two passes, no table of the whole graph in memory:
// 1. every shortcut, recovered from its own end (`recoverShortcut`, a port of Valhalla's
//    recovery): each of its edges must lead back to it, with the same edges in the same order
// 2. every edge: the number of (edge, shortcut) pairs the lookups find must be the number
//    pass 1 counted, so the lookups find nothing else
import { closeSync, fstatSync, openSync } from "node:fs";
import { decodeGraphId } from "../src/graph-id.ts";
import { GraphTile, PagedFile } from "../src/graph-tile.ts";
import { recoverShortcut, ShortcutIndex, type TileLookup } from "../src/shortcuts.ts";
import { listTarTiles, type TarTile } from "../src/tar.ts";

const tar = process.argv[2];
if (!tar) {
  console.error("usage: verify-shortcuts.ts <valhalla_tiles.tar>");
  process.exit(64);
}
const UNIT = 2 ** 25; // GraphId: the edge index starts at bit 25

const fd = openSync(tar, "r");
const entries = new Map<number, TarTile>();
for (const t of listTarTiles(fd, fstatSync(fd).size))
  if (decodeGraphId(t.tileKey).level <= 1) entries.set(t.tileKey, t);
const file = new PagedFile(fd);
const cache = new Map<number, GraphTile>();
const tileOf: TileLookup = (key) => {
  let tile = cache.get(key);
  if (!tile) {
    const entry = entries.get(key);
    if (!entry) return undefined;
    tile = new GraphTile(file, entry.offset, entry.size);
    cache.set(key, tile);
  }
  return tile;
};

const index = ShortcutIndex.fromTar(tar);
const tiles = index.tiles();
let shortcuts = 0;
let unrecovered = 0;
let pairs = 0;
let mismatches = 0;
const report = (what: string, ...ids: number[]) => {
  if (++mismatches <= 20) console.log(`MISMATCH ${what}`, ...ids);
};

let t0 = performance.now();
for (const { tileKey, edgeCount } of tiles) {
  const tile = tileOf(tileKey) as GraphTile;
  for (let i = 0; i < edgeCount; i++) {
    if (!tile.edge(i).isShortcut) continue;
    const shortcut = tileKey + i * UNIT;
    const edges = recoverShortcut(tileOf, shortcut);
    if (!edges) {
      unrecovered++;
      continue;
    }
    shortcuts++;
    pairs += edges.length;
    for (const edge of edges)
      if (!index.lookUp(edge).includes(shortcut))
        report("edge doesn't find its shortcut", edge, shortcut);
    const kept = index.edgesOf(shortcut);
    if (!kept || kept.length !== edges.length || kept.some((e, k) => e !== edges[k]))
      report("shortcut's edges differ", shortcut);
  }
}
console.log(
  `pass 1: ${shortcuts} shortcuts (${unrecovered} not recoverable), ${pairs} edges under them, ${Math.round(performance.now() - t0)} ms`,
);

t0 = performance.now();
let checked = 0;
let found = 0;
for (const { tileKey, edgeCount } of tiles) {
  for (let i = 0; i < edgeCount; i++) {
    found += index.lookUp(tileKey + i * UNIT).length;
    checked++;
  }
}
console.log(
  `pass 2: ${checked} edges on ${tiles.length} level 0/1 tiles, ${found} shortcuts found over them, ${Math.round(performance.now() - t0)} ms`,
);
if (found !== pairs)
  report("lookups over all edges found another number of shortcuts", found, pairs);

index.close();
closeSync(fd);
console.log(mismatches ? `${mismatches} differences` : "the same shortcuts for every edge");
process.exit(mismatches ? 1 : 0);
