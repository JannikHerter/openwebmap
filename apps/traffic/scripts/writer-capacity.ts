/**
 * Isolate the cost of writing live speeds, including real shortcut recovery.
 * Uses private synthetic archives only. Run from the repository root with Node 24.
 */
import { strict as assert } from "node:assert";
import { createHash, type Hash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { encodeGraphId, listTarTiles } from "@openwebmap/valhalla-traffic";
import {
  buildTar,
  graphTile,
  type TestEdge,
  trafficTile,
} from "@openwebmap/valhalla-traffic/testing";
import { LiveTrafficWriter } from "../src/live-traffic.ts";
import type { EdgeSpeed } from "../src/sources/types.ts";

const groups = 500;
const id = (level: number, tile: number, index: number) =>
  encodeGraphId({ level, tileId: 31_000 + tile, id: index });
const name = (level: number, tile: number) => `${level}/031/${String(tile).padStart(3, "0")}.gph`;

export const edgesPerTile = groups * 11;

/** One id per regular edge, in insertion order. Also used for the NDW replay. */
export function edgeAt(index: number) {
  const tile = Math.floor(index / edgesPerTile);
  const group = Math.floor((index % edgesPerTile) / 11);
  const edge = index % 11;
  return edge < 2 ? id(1, tile, 6 * group + 3 + edge) : id(2, tile, 9 * group + edge - 2);
}

// Each group has a motorway A–B–C with a shortcut over it in each direction
// (same layout as live-traffic.test.ts) and nine unrelated local edges.
function build(traffic: string, graph: string, tiles: number) {
  const roads: Array<[string, Buffer]> = [];
  const slots: Array<[string, Buffer]> = [];
  for (let t = 0; t < tiles; ++t) {
    const nodes: TestEdge[][] = [];
    for (let g = 0; g < groups; ++g) {
      const a = id(1, t, 3 * g),
        b = id(1, t, 3 * g + 1),
        c = id(1, t, 3 * g + 2);
      nodes.push(
        [
          { endNode: b, oppIndex: 0, length: 1000, superseded: 1 },
          { endNode: c, oppIndex: 1, length: 2000, isShortcut: true, shortcut: 1 },
        ],
        [
          { endNode: a, oppIndex: 0, length: 1000 },
          { endNode: c, oppIndex: 0, length: 1000 },
        ],
        [
          { endNode: b, oppIndex: 1, length: 1000, superseded: 1 },
          { endNode: a, oppIndex: 1, length: 2000, isShortcut: true, shortcut: 1 },
        ],
      );
    }
    roads.push([name(1, t), graphTile(id(1, t, 0), nodes)]);
    slots.push(
      [name(1, t), trafficTile(id(1, t, 0), 6 * groups)],
      [name(2, t), trafficTile(id(2, t, 0), 9 * groups)],
    );
  }
  writeFileSync(graph, buildTar(roads));
  writeFileSync(traffic, buildTar(slots));
}

export function writerFixture(dir: string, tiles: number) {
  assert(Number.isInteger(tiles) && tiles > 0 && tiles <= 500, "pass 1–500 tiles");
  const traffic = join(dir, "traffic.tar");
  const graph = join(dir, "valhalla_tiles.tar");
  build(traffic, graph, tiles);
  const fd = openSync(traffic, "r");
  let entries: ReturnType<typeof listTarTiles>;
  try {
    entries = listTarTiles(fd, fstatSync(fd).size);
  } finally {
    closeSync(fd);
  }
  const writer = new LiveTrafficWriter(traffic, graph);
  writer.init();
  assert.equal(writer.status.shortcutIndex?.tiles, tiles);
  return {
    writer,
    record(changed: number, hash: Hash) {
      const { edgesWithTraffic, closedEdges, shortcutsWithTraffic, closedShortcuts } =
        writer.status;
      const stats = {
        changed,
        edgesWithTraffic,
        closedEdges,
        shortcutsWithTraffic,
        closedShortcuts,
      };
      hash.update(JSON.stringify(stats));
      const data = readFileSync(traffic);
      // Keep zero vs nonzero (clean vs dirty), normalizing only wall clock time.
      // Include all tile headers and even the unwritten speed slots.
      for (const { offset, size } of entries) {
        if (data.readBigUInt64LE(offset + 8) !== 0n) data.writeBigUInt64LE(1n, offset + 8);
        hash.update(data.subarray(offset, offset + size));
      }
      return stats;
    },
  };
}

function measure(dir: string, tiles: number) {
  const { writer, record } = writerFixture(dir, tiles);
  try {
    global.gc?.();
    const speeds = new Map<number, EdgeSpeed>();
    for (let k = 0; k < edgesPerTile * tiles; ++k)
      speeds.set(edgeAt(k), {
        origin: "test",
        speedKph: 10 + (k % 60),
        freeFlowKph: 100,
        closed: k % 17 === 0,
      });
    const hash = createHash("sha256");
    function write() {
      const start = process.cpuUsage();
      const changed = writer.apply(speeds);
      const cpu = process.cpuUsage(start);
      const peakKiB = process.resourceUsage().maxRSS;
      console.log({
        ...record(changed, hash),
        peakKiB,
        cpuMs: Math.round((cpu.user + cpu.system) / 1000),
      });
      return changed;
    }
    assert.equal(write(), 13 * groups * tiles);
    assert.equal(writer.status.shortcutsWithTraffic, 2 * groups * tiles);
    assert.equal(write(), 0);
    let i = 0;
    for (const [key, value] of speeds) {
      if (i % 4 === 0) speeds.delete(key);
      else if (i % 5 === 0) speeds.set(key, { ...value, closed: !value.closed });
      ++i;
    }
    assert(write() > 0);
    speeds.clear();
    assert(write() > 0);
    console.log(hash.digest("hex"));
  } finally {
    writer.close();
  }
}

if (import.meta.main) {
  mkdirSync("data/research", { recursive: true });
  const dir = mkdtempSync("data/research/writer-");
  try {
    measure(dir, Number(process.argv[2] ?? 90));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
