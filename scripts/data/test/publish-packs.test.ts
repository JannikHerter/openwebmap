// scripts/data/publish-packs.py: new packs of the engine go into service as a whole or not at all,
// the releases share what didn't change, and the one before is there to go back to.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32 } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../publish-packs.py");

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-packs-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

/** A pack with one section of short blocks, as engine/crates/owm-store/src/write.rs lays it out. */
function pack(file: string, section: string, blocks: string[], meta: Buffer = Buffer.alloc(0)) {
  const stored = blocks.map((b) => Buffer.from(b));
  const page = Buffer.concat([
    Buffer.from([0, ...stored.map((b) => b.length)]),
    ...stored.map((b) => u32(crc32(b))),
  ]);
  const at = Buffer.concat(stored).length;
  const table = Buffer.concat([
    Buffer.from([1, section.length]),
    Buffer.from(section),
    Buffer.from([0, 0, 0, 0, blocks.length, at, meta.length]),
    meta,
    Buffer.from([page.length]),
    u32(crc32(page)),
  ]);
  const checked = Buffer.concat([
    page,
    table,
    Buffer.from("OWMPACK2"),
    u64(at),
    u64(at + page.length),
    Buffer.alloc(4),
  ]);
  const crc = u32(crc32(checked));
  writeFileSync(join(root, file), Buffer.concat([...stored, checked, crc]));
  return crc;
}

/** One with a sheet and a linked block, as the search's have them. The linked one's text says nothing in the root. */
function searchPack(file: string, linked: string) {
  const own = (rest: Buffer, at: number) =>
    Buffer.concat([
      u32((crc32(rest) ^ Number(((BigInt(at) * 0x9e3779b97f4a7c15n) >> 32n) & 0xffffffffn)) >>> 0),
      rest,
    ]);
  // (the second one's checksum has its place in it)
  const sheets = [0, 4096].map((at) => own(Buffer.alloc(4092, `houses ${at}`), at));
  const at = 8192;
  const blocks = Buffer.concat([...sheets, own(Buffer.from(linked), at)]);
  const varint = (n: number) => (n < 128 ? [n] : [(n & 127) | 128, n >> 7]);
  const section = (name: string, kind: number, count: number, start: number) =>
    Buffer.concat([
      Buffer.from([name.length]),
      Buffer.from(name),
      Buffer.from([0, 0, 0, kind, count, ...varint(start), 0]),
    ]);
  const end = u64(blocks.length);
  const checked = Buffer.concat([
    Buffer.from([2]),
    section("houses", 3, 2, 0),
    section("areas", 2, 0, at),
    Buffer.from("OWMPACK2"),
    end,
    end,
    Buffer.alloc(4),
  ]);
  writeFileSync(join(root, file), Buffer.concat([blocks, checked, u32(crc32(checked))]));
}

function run(args: string[], env: Record<string, string> = {}) {
  try {
    execFileSync("python3", ["-I", SCRIPT, join(root, "data"), ...args], {
      env: { PATH: process.env.PATH ?? "", ...env },
      stdio: "pipe",
    });
    return "";
  } catch (error) {
    return String((error as { stderr: Buffer }).stderr);
  }
}
const publish = (changes: Record<string, string>, env?: Record<string, string>) =>
  run(
    ["publish", "europe", ...Object.entries(changes).map(([k, f]) => `${k}=${f && join(root, f)}`)],
    env,
  );

type Release = { datasets: Record<string, { file: string; len: number }[]> };
const read = (file: string) => JSON.parse(readFileSync(join(root, "data", file), "utf8"));
const current = (): string => read("current.json").manifest;
/** The file of each dataset of the release in service. */
const files = () =>
  Object.fromEntries(
    Object.entries((read(current()) as Release).datasets).map(([name, [top]]) => {
      expect(statSync(join(root, "data", top?.file ?? "")).size).toBe(top?.len);
      return [name, top?.file];
    }),
  );
const packs = () => readdirSync(join(root, "data/packs")).map((f) => `packs/${f}`);

it("replaces only the datasets given, and a release that says nothing new isn't one", () => {
  const graph = pack("graph", "roads", ["one", "two"]);
  pack("tree", "links", ["a"], graph);
  expect(publish({ graph: "graph", "hierarchy.car": "tree" })).toBe("");
  const first = files();
  expect(first.graph).toMatch(/^packs\/graph-[0-9a-f]{32}\.pack$/);

  pack("transit", "trips", ["monday"]);
  expect(publish({ transit: "transit" })).toBe("");
  expect(files()).toEqual({ ...first, transit: expect.stringMatching(/^packs\/transit-/) });
  expect(readdirSync(join(root, "data/europe"))).toHaveLength(2);

  pack("transit", "trips", ["monday"]);
  const now = current();
  expect(publish({ transit: "transit" })).toBe("");
  expect(current()).toBe(now);
  expect(existsSync(join(root, "transit"))).toBe(false);

  // the same one also mends a pack that is damaged on the disk
  const file = join(root, "data", files().transit ?? "");
  const good = readFileSync(file);
  writeFileSync(file, "damaged");
  writeFileSync(join(root, "transit"), good);
  expect(publish({ transit: "transit" })).toBe("");
  expect(readFileSync(file)).toEqual(good);
});

it("refuses a damaged pack and a hierarchy of another graph, and changes nothing", () => {
  const graph = pack("graph", "roads", ["one", "two"]);
  pack("tree", "links", ["a"], graph);
  expect(publish({ graph: "graph", "hierarchy.car": "tree" })).toBe("");
  const before = [current(), files(), packs()];

  pack("graph", "roads", ["one", "six"]);
  expect(publish({ graph: "graph" })).toMatch(/hierarchy\.car was made from another graph/);
  const damaged = readFileSync(join(root, "graph"));
  damaged[1] = 0;
  writeFileSync(join(root, "graph"), damaged);
  expect(publish({ graph: "graph", "hierarchy.car": "" })).toMatch(/a block of page 0 is damaged/);
  expect([current(), files(), packs()]).toEqual(before);
  expect(existsSync(join(root, "graph"))).toBe(true);
});

it("keeps the release before, to go back to, and what an app may still read", () => {
  const days = ["monday", "tuesday", "wednesday", "thursday"].map((day, i) => {
    pack("transit", "trips", [day]);
    // (none was in service in the last hours, except for the last call)
    expect(publish({ transit: "transit" }, i < 3 ? { KEEP_HOURS: "-1" } : {})).toBe("");
    return files().transit;
  });
  // monday went with wednesday's release; tuesday's was replaced a moment ago
  expect(packs().sort()).toEqual(days.slice(1).sort());

  // Back to wednesday's, all of them old by now. It is in service until friday's comes, so it stays
  // when saturday's comes too. Thursday's left service long ago.
  expect(run(["back"])).toBe("");
  expect(files().transit).toBe(days[2]);
  for (const release of readdirSync(join(root, "data/europe"))) {
    utimesSync(join(root, "data/europe", release), 1, 1);
  }
  for (const day of ["friday", "saturday"]) {
    pack("transit", "trips", [day]);
    expect(publish({ transit: "transit" })).toBe("");
    days.push(files().transit);
  }
  expect(packs().sort()).toEqual([days[2], days[4], days[5]].sort());
});

it("leaves the new packs where they were until they are in service", () => {
  pack("transit", "trips", ["monday"]);
  // (no release can be written: a file is in the place of its folder)
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "data/europe"), "");
  expect(publish({ transit: "transit" })).not.toBe("");
  expect(existsSync(join(root, "transit"))).toBe(true);
  rmSync(join(root, "data/europe"));
  expect(publish({ transit: "transit" })).toBe("");
  expect(existsSync(join(root, "transit"))).toBe(false);
  expect(packs()).toEqual([files().transit]);

  // the same pack again: what is in service stays, and is never the file that comes from the build
  const inode = () => statSync(join(root, "data", files().transit ?? "")).ino;
  const there = inode();
  pack("transit", "trips", ["monday"]);
  pack("graph", "roads", ["one"]);
  expect(publish({ transit: "transit", graph: "graph" })).toBe("");
  expect(inode()).toBe(there);

  // a link would point to nowhere, a pack in service would lose its name
  pack("other", "trips", ["tuesday"]);
  symlinkSync("other", join(root, "link"));
  expect(publish({ transit: "link" })).toMatch(/is a link/);
  expect(publish({ other: `data/${files().transit}` })).toMatch(/in service already/);
});

it("names a pack whose blocks aren't in its root by all of its bytes", () => {
  searchPack("search", "Bonn");
  expect(publish({ search: "search" })).toBe("");
  const first = files();
  searchPack("search", "Köln");
  expect(publish({ search: "search" })).toBe("");
  expect(files().search).not.toBe(first.search);
  expect(run(["back"])).toBe("");
  expect(files()).toEqual(first);

  // one of the same length in its place, whole in itself: not what the release before names
  searchPack("search", "Trier");
  expect(publish({ search: "search" })).toBe("");
  const second = files();
  searchPack("other", "Kiel");
  writeFileSync(join(root, "data", first.search ?? ""), readFileSync(join(root, "other")));
  expect(run(["back"])).toMatch(/isn't the pack/);
  expect(files()).toEqual(second);

  searchPack("search", "Trier");
  const bytes = readFileSync(join(root, "search"));
  bytes[5000] = 1;
  writeFileSync(join(root, "search"), bytes);
  expect(publish({ search: "search" })).toMatch(/section houses: a sheet is damaged/);
  expect(files()).toEqual(second);
});
