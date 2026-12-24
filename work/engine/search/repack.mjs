// A pack of the moonshot branch (OWMPACK1) for the newer owm-store (OWMPACK2, #821): the blocks stay, only the end is written
// anew. node repack.mjs IN OUT   (a second: btrfs shares the blocks, no second 4 GB). Prints what a manifest needs.
import { copyFileSync, constants, openSync, readSync, fstatSync, truncateSync, writeSync, closeSync } from "node:fs";
import { crc32 } from "node:zlib";
const [, , from, to] = process.argv;
copyFileSync(from, to, constants.COPYFILE_FICLONE);
const f = openSync(to, "r+"), size = fstatSync(f).size;
const read = (at, len) => { const b = Buffer.alloc(len); readSync(f, b, 0, len, at); return b; };
const tail = read(size - 32, 32);
if (tail.toString("latin1", 0, 8) !== "OWMPACK1") throw new Error(tail.toString("latin1", 0, 8));
const root = Number(tail.readBigUInt64LE(8)), table = Number(tail.readBigUInt64LE(16));
const old = read(root, size - root - 32); let p = table - root;
const varint = () => { let v = 0, m = 1, x; do { x = old[p++]; v += (x & 127) * m; m *= 128; } while (x & 128); return v; };
const put = (v) => { const o = []; do { let x = v % 128; v = Math.floor(v / 128); if (v) x |= 128; o.push(x); } while (v); return Buffer.from(o); };
const take = (n) => old.subarray(p, (p += n));
const PAGE = Number(process.env.PAGE ?? 512), sections = [], dirs = []; let dirAt = root;
for (let n = varint(); n > 0; n--) {
  const name = take(varint()), head = take(4), count = varint(), dir = varint(), meta = take(varint());
  const s = { name, head, count, meta, place: dir, pages: [] };
  if (head[3] === 0 && count) {
    if (count > PAGE || dir < root) throw new Error("a large directory");
    take(4);
    const page = old.subarray(dir - root, dir - root + 8 + 7 * count), lens = [], crcs = [];
    for (let i = 0; i < count; i++) { lens.push(put(page.readUIntLE(8 + 7 * i, 3))); crcs.push(page.subarray(11 + 7 * i, 15 + 7 * i)); }
    const now = Buffer.concat([put(Number(page.readBigUInt64LE(0))), ...lens, ...crcs]);
    s.place = dirAt; dirs.push(now); dirAt += now.length; s.pages.push(now);
  } else if (head[3] === 1) throw new Error("a keyed section");
  sections.push(s);
}
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; }, u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const parts = [...dirs, put(sections.length)];
for (const s of sections) parts.push(put(s.name.length), s.name, s.head, put(s.count), put(s.place), put(s.meta.length), s.meta, ...s.pages.flatMap((g) => [put(g.length), u32(crc32(g))]));
parts.push(Buffer.from("OWMPACK2"), u64(root), u64(dirAt), Buffer.alloc(4));
const end = Buffer.concat(parts), all = Buffer.concat([end, u32(crc32(end))]);
truncateSync(to, root); writeSync(f, all, 0, all.length, root); closeSync(f);
console.log(JSON.stringify({ len: root + all.length, root }));
