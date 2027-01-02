// Judges a whole country piece by piece, so that it fits into the memory of a small machine:
//
//   node country.ts <folder> <country code>
//
// The folder has osm.pbf (what has a name or an address, see `osmium tags-filter` in docs/address-rules.md), truth.tsv
// (truth.sh) and dump.slim (`address-lab slim`). Needs osmium, and owm-living and address-lab in $BIN. Writes
// score.txt and misses.txt.
//
// Each piece gets the objects around it as well, farther than any rule looks (`Thing::reach`), so that the sum is
// the score of the whole country.
import { execFileSync } from "node:child_process";
import { createReadStream, createWriteStream, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

type Box = { w: number; s: number; e: number; n: number };

/** Degrees of 17 km at least, up to 60° north. */
const MARGIN = { lon: 0.31, lat: 0.155 };
/** As many addresses as a piece may have. */
const MOST = Number(process.env.MOST ?? 350_000);

/** Splits a box at the middle of its spots until none has more than `most`. */
export function split(box: Box, spots: [number, number][], most: number): Box[] {
  if (spots.length <= most) return spots.length ? [box] : [];
  const wide = box.e - box.w > 1.5 * (box.n - box.s);
  const axis = wide ? 0 : 1;
  const sorted = spots.map((s) => s[axis]).sort((a, b) => a - b);
  // (a register has several addresses at one spot: the cut has to leave some on both sides)
  const cut = sorted[sorted.length >> 1] ?? 0;
  const [low, high] = [spots.filter((s) => s[axis] < cut), spots.filter((s) => s[axis] >= cut)];
  if (!low.length || !high.length) return [box];
  return [
    ...split(wide ? { ...box, e: cut } : { ...box, n: cut }, low, most),
    ...split(wide ? { ...box, w: cut } : { ...box, s: cut }, high, most),
  ];
}

async function* lines(file: string) {
  for await (const line of createInterface({ input: createReadStream(file) })) yield line;
}

/** Writes each line to the pieces that `place` is in. */
async function deal(
  from: string,
  boxes: Box[],
  to: (n: number) => string,
  more: number,
  place: (line: string) => [number, number] | undefined,
) {
  const out = boxes.map((_, n) => createWriteStream(to(n)));
  for await (const line of lines(from)) {
    const at = place(line);
    if (!at) continue;
    for (const [n, b] of boxes.entries()) {
      const [lon, lat] = at;
      if (lon < b.w - more || lon >= b.e + more || lat < b.s - more || lat >= b.n + more) continue;
      const stream = out[n];
      if (stream && !stream.write(`${line}\n`)) await new Promise((go) => stream.once("drain", go));
    }
  }
  await Promise.all(out.map((o) => new Promise((done) => o.end(done))));
}

if (import.meta.main) {
  const [dir = ".", country = ""] = process.argv.slice(2);
  const bin = process.env.BIN ?? "engine/target/release";
  const run = (command: string, args: string[]) =>
    execFileSync(command, args, {
      maxBuffer: 1 << 28,
      stdio: ["ignore", "pipe", "inherit"],
    }).toString();
  const spots: [number, number][] = [];
  const point = (line: string): [number, number] => {
    const [lon, lat] = line.split("\t", 2);
    return [Number(lon), Number(lat)];
  };
  for await (const line of lines(`${dir}/truth.tsv`)) spots.push(point(line));
  // the outer boxes reach a little farther than the last address
  const all = { w: 180, s: 90, e: -180, n: -90 };
  for (const [lon, lat] of spots) {
    all.w = Math.min(all.w, lon - 0.01);
    all.e = Math.max(all.e, lon + 0.01);
    all.s = Math.min(all.s, lat - 0.01);
    all.n = Math.max(all.n, lat + 0.01);
  }
  const boxes = split(all, spots, MOST);
  spots.length = 0;
  console.error(`${boxes.length} pieces`);
  const work = `${dir}/pieces`;
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  // a house at the edge finds its address in the register beyond it
  await deal(`${dir}/truth.tsv`, boxes, (n) => `${work}/${n}.tsv`, 0.003, point);
  await deal(
    `${dir}/dump.slim`,
    boxes,
    (n) => `${work}/${n}.slim`,
    0,
    (line) => {
      const at = /"centroid":\[([-\d.e]+),([-\d.e]+)\]/.exec(line);
      return at ? [Number(at[1]), Number(at[2])] : undefined;
    },
  );
  const { lon, lat } = MARGIN;
  for (const [n, b] of boxes.entries()) {
    const [register, dump, store] = [`${work}/${n}.tsv`, `${work}/${n}.slim`, `${work}/store`];
    const [osm, box] = [`${work}/${n}.osm.pbf`, [b.w - lon, b.s - lat, b.e + lon, b.n + lat]];
    // whole borders, also where only a corner of them is near
    const how = ["-s", "smart", "-S", "types=any", "--no-progress", "-O", "-b", box.join(",")];
    run("osmium", ["extract", ...how, `${dir}/osm.pbf`, "-o", osm]);
    run(`${bin}/owm-living`, ["build", osm, store, "4"]);
    const out = [`${work}/${n}.miss`, `counts=${work}/${n}.counts`];
    run(`${bin}/address-lab`, ["compare", register, store, country, dump, ...out]);
    for (const f of [register, dump, store, osm]) rmSync(f, { recursive: true });
    console.error(`piece ${n + 1} of ${boxes.length}`);
  }
  const counts = boxes.map((_, n) => `${work}/${n}.counts`);
  writeFileSync(`${dir}/score.txt`, run(`${bin}/address-lab`, ["sum", ...counts]));
  const misses = createWriteStream(`${dir}/misses.txt`);
  for (const n of boxes.keys())
    for await (const line of lines(`${work}/${n}.miss`)) misses.write(`${line}\n`);
  misses.end();
}
