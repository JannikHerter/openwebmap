// infra/valhalla/lower-bounds/pack_lower_bounds.cc: the packed file has the same numbers. The tool
// compares them itself, with the code the router reads both formats with (lower_bounds_format.h).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const SOURCE = join(
  import.meta.dirname,
  "../../../infra/valhalla/lower-bounds/pack_lower_bounds.cc",
);
const NONE = 0xffffffff;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lower-bounds-"));
  const built = spawnSync("g++", ["-std=c++20", "-O1", "-Wall", SOURCE, "-o", join(dir, "pack")], {
    encoding: "utf8",
  });
  if (built.status !== 0) throw new Error(`g++: ${built.error ?? built.stderr}`);
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true }));

type Arc = [head: number, out: number, into: number];

/** A plain file: a vertex per node, the arcs per vertex, a turn per edge. */
function plain(name: string, nodes: number[], arcs: Arc[][], turns: number[]) {
  const all = arcs.flat();
  let end = 0;
  const starts = [0, ...arcs.map((a) => (end += a.length))];
  const numbers = Uint32Array.from([...nodes, ...starts, ...all.flat()]);
  const header = BigUint64Array.from(
    [0, 1, nodes.length, turns.length, arcs.length, all.length, 7, 0].map(BigInt),
  );
  const file = Buffer.concat([
    Buffer.from(header.buffer),
    Buffer.alloc(48), // a tile, without nodes
    Buffer.from(numbers.buffer),
    Uint8Array.from(turns),
  ]);
  file.write("WBOUNDS2");
  writeFileSync(join(dir, name), file);
  return file;
}
function pack(from: string, to: string, ...options: string[]) {
  return spawnSync(join(dir, "pack"), [...options, join(dir, from), join(dir, to)], {
    encoding: "utf8",
  });
}

it("keeps every number, in fewer bytes", () => {
  // (the same numbers in every run)
  let seed = 1;
  const random = (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  const vertices = 1000; // no multiple of a group
  const nodes = Array.from({ length: 3001 }, (_, n) =>
    // (a group without any vertex, and nodes without one between others)
    (n >= 128 && n < 192) || random(5) === 0 ? NONE : random(vertices),
  );
  const cost = () => random(2 ** random(31));
  const arcs = Array.from({ length: vertices }, (_, v): Arc[] =>
    v === 0 || (v >= 256 && v < 320)
      ? [] // (a group without arcs)
      : Array.from({ length: random(6) }, () => {
          const [out, into] = [cost(), cost()];
          const closed = random(4);
          return [random(v), closed === 1 ? NONE : out, closed === 2 ? NONE : into];
        }),
  );
  const before = plain(
    "a",
    nodes,
    arcs,
    Array.from({ length: 777 }, () => random(256)),
  );
  const done = pack("a", "b");
  expect(done.stderr).toContain("every number compared");
  expect(done.status).toBe(0);
  const after = readFileSync(join(dir, "b"));
  expect(after.toString("latin1", 0, 8)).toBe("WBOUNDS3");
  expect(after.length).toBeLessThan(before.length);
  // and back, for a router that doesn't read packed ones: the same file
  expect(pack("b", "c", "--plain").status).toBe(0);
  expect(readFileSync(join(dir, "c")).equals(before)).toBe(true);
  rmSync(join(dir, "c"));
});

it("packs the largest numbers there can be, and a file with nothing in it", () => {
  const most = NONE - 1;
  plain(
    "a",
    [0, 1, NONE],
    [
      [],
      [
        [0, 0, most],
        [0, most, 0],
        [0, most, NONE],
      ],
    ],
    [255],
  );
  expect(pack("a", "b").status).toBe(0);
  plain("a", [], [], []);
  expect(pack("a", "b").status).toBe(0);
});

it("leaves the plain file and no half a one when something is wrong", () => {
  const good = plain("a", [0, 1], [[], [[0, 5, 6]]], [1, 2, 3]);
  // over itself, as build-routing.sh does it
  expect(pack("a", "a").status).toBe(0);
  const again = pack("a", "c");
  expect(again.status).toBe(1);
  expect(again.stderr).toContain("is packed already");
  writeFileSync(join(dir, "cut"), good.subarray(0, -1));
  expect(pack("cut", "c").stderr).toContain("is cut off");
  writeFileSync(join(dir, "cut"), readFileSync(join(dir, "a")).subarray(0, -1));
  expect(pack("cut", "c").stderr).toContain("is cut off");
  // as long as before, but with a place or a width in it that can't be: not read elsewhere instead
  const packed = readFileSync(join(dir, "a"));
  const arcs = 64 + 16 + 48 + 16 + Number(packed.readBigUInt64LE(64)); // where the group starts
  for (const [file, at, ...options] of [
    [good, 8], // the number of tiles
    [good, 64 + 48 + 2 * 4], // where the first vertex' arcs start
    [packed, 64, "--plain"], // the bytes of the nodes
    [packed, arcs, "--plain"],
    [packed, arcs + 16 + 8, "--plain"], // a width
    [packed, 64 + 16 + 48 + 8, "--plain"], // where the nodes' groups end
  ] as const) {
    const damaged = Buffer.from(file);
    damaged.fill(0xff, at, at + 4);
    damaged[at + 4] = 0x10;
    writeFileSync(join(dir, "cut"), damaged);
    const refused = pack("cut", "c", ...options);
    expect(refused.status, `${at}`).toBe(3);
    expect(refused.stderr).toContain("is damaged");
  }
  writeFileSync(join(dir, "cut"), "");
  expect(pack("cut", "c").status).toBe(3);
  // one arc read twice and another not at all: as many as there should be
  const twice = plain("cut", [], [[], [[0, 1, 1]], [[0, 2, 2]], [[1, 3, 3]], [[2, 4, 4]]], []);
  for (const [i, start] of [0, 0, 2, 1, 3, 9].entries())
    twice.writeUInt32LE(start, 64 + 48 + i * 4);
  writeFileSync(join(dir, "cut"), twice);
  expect(pack("cut", "c").stderr).toContain("cut is damaged");
  // the same in a packed group, and other numbers that packing never writes
  const arc = (head: number): Arc => [head, 5, 6];
  plain("cut", [0, 1, 2, 3], [[], [arc(0)], [arc(1)], [arc(2)]], []);
  expect(pack("cut", "small").status).toBe(0);
  const small = readFileSync(join(dir, "small"));
  const nodes = 64 + 16 + 48 + 16;
  const group = nodes + Number(small.readBigUInt64LE(64)) + 16;
  expect([...small.subarray(group + 12, group + 14)]).toEqual([0b11100100, 0b11111111]); // ends 0 1 2 3, 3 …
  for (const [at, ...bytes] of [
    [group + 12, 0b10000100], // ends 0 1 0 2
    [nodes + 4, 33], // a node's width
    [nodes, 0xff, 0xff, 0xff, 0xff], // the least vertex
    [group, 0xff, 0xff, 0xff, 0xff], // the least head
    [group + 4, 0xff, 0xff, 0xff, 0xff], // the least cost
    [group, 1], // each arc leads one vertex higher: to its own
    [nodes, 1], // the last node's vertex isn't there
  ] as const) {
    const damaged = Buffer.from(small);
    damaged.set(bytes, at);
    writeFileSync(join(dir, "cut"), damaged);
    const refused = pack("cut", "c", "--plain");
    expect(refused.stderr, `${at}`).toContain("is damaged");
    expect(refused.status).toBe(3);
  }
  plain("closed", [0, 1], [[], [[0, NONE, NONE]]], []);
  expect(pack("closed", "c").stderr).toContain("closed both ways");
  expect(existsSync(join(dir, "c"))).toBe(false);
});
