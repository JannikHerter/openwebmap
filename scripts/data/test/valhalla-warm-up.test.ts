// infra/valhalla/warm-up.py: what it reads of a graph and its lower bounds after a start.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const SCRIPT = join(import.meta.dirname, "../../../infra/valhalla/warm-up.py");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "warm-up-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

// Valhalla's archive: index.bin (offset, tile id, size), then the tiles by level
function graph(levels: number[], tileSize: number) {
  const start = 512 + 512;
  const index = Buffer.alloc(levels.length * 16);
  levels.forEach((level, i) => {
    index.writeBigUInt64LE(BigInt(start + i * tileSize), i * 16);
    index.writeUInt32LE((i << 3) | level, i * 16 + 8);
    index.writeUInt32LE(tileSize, i * 16 + 12);
  });
  const head = Buffer.alloc(512);
  head.write("index.bin");
  head.write("0000644\0", 100);
  head.write(`${index.length.toString(8).padStart(11, "0")}\0`, 124);
  head.write("        ", 148);
  head.write("0", 156);
  let sum = 0;
  for (const byte of head) sum += byte;
  head.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const file = Buffer.alloc(start + levels.length * tileSize);
  head.copy(file);
  index.copy(file, 512);
  writeFileSync(join(dir, "valhalla_tiles.tar"), file);
}

// the budget in bytes instead of a share of the container's memory
function warmUp(budget: number) {
  const run = `import importlib.util, sys
spec = importlib.util.spec_from_file_location("w", sys.argv[1]); w = importlib.util.module_from_spec(spec); spec.loader.exec_module(w)
w.limit = lambda: ${budget} / w.SHARE
sys.argv = ["", sys.argv[2]]; w.main()`;
  const done = spawnSync("python3", ["-I", "-c", run, SCRIPT, dir], { encoding: "utf8" });
  expect(done.stderr).toBe("");
  expect(done.status).toBe(0);
  return done.stdout.replace(/in [\d.]+ s/, "in … s").trim();
}

const MB = 1_000_000;

it("reads the motorways, and only a page of each other tile", () => {
  graph([0, 0, 0, 1, 2, 2], 2 * MB);
  expect(warmUp(100 * MB)).toBe("Warm-up: 6 MB read in … s");
});

it("reads the lists of tiles of all lower bounds, and the arcs of the cars'", () => {
  graph([2], MB);
  mkdirSync(join(dir, "lower-bounds"));
  // tiles 1 MB, vertices of the nodes 4 MB, first arcs 2 MB, arcs 6 MB, turns 7 MB
  const parts = [0, 20_833, 1_000_000, 7 * MB, 500_000, 500_000];
  const bounds = Buffer.alloc(20 * MB + 64);
  parts.forEach((n, i) => {
    bounds.writeBigUInt64LE(BigInt(n), i * 8);
  });
  writeFileSync(join(dir, "lower-bounds/bicycle-city.bounds"), bounds);
  writeFileSync(join(dir, "lower-bounds/road.bounds"), bounds);
  expect(warmUp(100 * MB)).toBe("Warm-up: 10 MB read in … s");
});

it("finds the same parts in packed lower bounds", () => {
  graph([2], MB);
  mkdirSync(join(dir, "lower-bounds"));
  // tiles 1 MB, groups of nodes 0.5 MB and their data 3 MB, of vertices 0.25 MB and theirs 4 MB,
  // turns 7 MB
  const parts = [0, 20_833, 4_000_000, 7 * MB, 2_000_000, 500_000];
  const bounds = Buffer.alloc(16 * MB);
  parts.forEach((n, i) => {
    bounds.writeBigUInt64LE(BigInt(n), i * 8);
  });
  bounds.write("WBOUNDS3");
  bounds.writeBigUInt64LE(BigInt(3 * MB), 64);
  bounds.writeBigUInt64LE(BigInt(4 * MB), 72);
  writeFileSync(join(dir, "lower-bounds/road.bounds"), bounds);
  // (1 + 0.25 + 4 MB)
  expect(warmUp(100 * MB)).toBe("Warm-up: 5 MB read in … s");
});

it("stops at its share of the memory", () => {
  graph([0, 0, 0, 0, 0, 0], 2 * MB);
  expect(warmUp(5 * MB)).toBe("Warm-up: 4 MB read in … s, all it may");
});

it("only says so when there is no graph", () => {
  expect(warmUp(100 * MB)).toMatch(
    /^Warm-up: 0 MB read in … s, then stopped: .*valhalla_tiles\.tar/,
  );
});
