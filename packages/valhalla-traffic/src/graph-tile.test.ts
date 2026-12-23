import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeGraphId } from "./graph-id.ts";
import { GraphTile, PagedFile } from "./graph-tile.ts";
import { graphTile } from "./testing.ts";

describe("PagedFile", () => {
  let dir: string;
  let fd: number;
  const data = Buffer.alloc(4096);
  for (let i = 0; i < data.length / 4; i++) data.writeUInt32LE(i * 7919, i * 4);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "owm-paged-"));
    const path = join(dir, "file");
    writeFileSync(path, data);
    fd = openSync(path, "r");
  });
  afterEach(() => {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads the same words as the file, with fewer pages than the file has", () => {
    const file = new PagedFile(fd, 64, 3);
    // back and forth over the whole file, so pages are evicted and read again
    for (const pos of [0, 4000, 64, 2048, 60, 4092, 0, 1000, 3000, 4])
      expect(file.u32(pos)).toBe(data.readUInt32LE(pos));
    for (let pos = 0; pos < data.length; pos += 4)
      expect(file.u32(pos)).toBe(data.readUInt32LE(pos));
    expect(file.u8(4095)).toBe(data[4095]);
    expect(file.reads).toBeGreaterThan(64);
  });

  it("refuses unaligned words and reads past the end", () => {
    const file = new PagedFile(fd, 64, 2);
    expect(() => file.u32(62)).toThrow(/unaligned/);
    file.u32(0); // page 0 loaded: an unaligned word in it is refused all the same
    expect(() => file.u32(2)).toThrow(/unaligned/);
    expect(() => file.u32(4096)).toThrow(/past the end/);
  });

  it("keeps a short last page short when it is read again", () => {
    const file = new PagedFile(fd, 1000, 2); // pages of 1000 bytes: the last has 96
    expect(file.u32(4092)).toBe(data.readUInt32LE(4092));
    file.u32(0); // another page in between
    expect(file.u32(4092)).toBe(data.readUInt32LE(4092));
    expect(() => file.u32(4096)).toThrow(/past the end/);
  });

  it("reads on after its pages were released, from the file again", () => {
    const file = new PagedFile(fd, 64, 2);
    file.u32(0);
    file.u32(64);
    file.release();
    expect(file.u32(4)).toBe(data.readUInt32LE(4));
    expect(file.u8(65)).toBe(data[65]);
    expect(file.reads).toBe(4);
  });

  it("reads a tile in the middle of the file like one in a buffer", () => {
    const key = encodeGraphId({ level: 1, tileId: 51305, id: 0 });
    const tile = graphTile(key, [
      [{ endNode: key + 2 ** 25, oppIndex: 0, length: 1234, speed: 90 }],
      [],
    ]);
    const path = join(dir, "tiles");
    writeFileSync(path, Buffer.concat([Buffer.alloc(512), tile]));
    const tfd = openSync(path, "r");
    try {
      const paged = new GraphTile(new PagedFile(tfd, 128, 2), 512, tile.length);
      const own = GraphTile.fromBuffer(tile);
      expect([paged.tileKey, paged.nodeCount, paged.edgeCount]).toEqual([key, 2, 1]);
      expect(paged.edge(0).length).toBe(1234);
      expect(paged.edge(0).speed).toBe(own.edge(0).speed);
      expect(paged.edge(0).endNode).toBe(own.edge(0).endNode);
    } finally {
      closeSync(tfd);
    }
  });
});
