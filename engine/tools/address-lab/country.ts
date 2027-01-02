// Judges a whole country piece by piece, so that it fits into the memory of a small machine:
//
//   node country.ts <folder> <country code>
//
// The folder has osm.pbf (what has a name or an address, see `osmium tags-filter` in docs/address-rules.md), truth.tsv
// (truth.sh) and dump.slim (`address-lab slim`). Needs osmium, and owm-living and address-lab in $BIN. Writes
// score.txt and misses.txt.
//
// The sum is the score of the whole country, however large the pieces are (MOST: as many addresses as one may have). For that
// each piece gets what lies around it as well, farther than any rule looks (`Thing::reach`), all large borders, the
// register farther than the judge looks, and the names of all places in the register. osmium takes what has a point in a box,
// so a road without a point for 14 km or a village 80 km wide could be missing: score.txt says how far that is from what there is.
// A piece has the objects that the dump has in it, and the rules ask from the map's middle of them: that far apart they may be 0.7 km
// (HOUSES without the 6.5 km that a road needs), and score.txt has that too.
import { execFileSync } from "node:child_process";
import { createReadStream, createWriteStream, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

type Box = { w: number; s: number; e: number; n: number };

/**
 * How far around a piece things are needed, in degrees that are at least so long up to 60° north. Houses and roads: 500 m, and a road's
 * up to 5 km from its middle on both sides, 6 km. Settlements: 40 km for a city, and the borders that far, since a settlement may have one.
 * The register: 500 m around an address 150 m away, and that around every row about an object, 0.01 apart at most (see `APART`).
 */
const HOUSES = { lon: 0.13, lat: 0.065 };
const PLACES = { lon: 0.78, lat: 0.39 };
const REGISTER = { lon: 0.024, lat: 0.017 };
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

/**
 * The dump often has several rows about one object, and not always at quite the same place: near a cut they would be in two pieces, and
 * the object counted twice. All of them go to the piece of the one farthest west (of those the farthest south). Remembers only
 * places as near to a cut as this, in degrees; in six regions two rows are at most 0.0084 apart.
 */
const APART = 0.02;

/** In which piece the rows of an object belong, once all are noted; -1 for one that lies in none. */
export function together(boxes: Box[]) {
  const has = (b: Box, [lon, lat]: [number, number], more = 0) =>
    lon >= b.w - more && lon < b.e + more && lat >= b.s - more && lat < b.n + more;
  const first = new Map<string, [number, number]>();
  return {
    note(id: string, at: [number, number]) {
      if (boxes.filter((b) => has(b, at, APART)).length < 2) return;
      const known = first.get(id);
      if (!known || at[0] < known[0] || (at[0] === known[0] && at[1] < known[1])) first.set(id, at);
    },
    piece: (id: string, at: [number, number]): number =>
      boxes.findIndex((b) => has(b, first.get(id) ?? at)),
  };
}

async function* lines(file: string) {
  for await (const line of createInterface({ input: createReadStream(file) })) yield line;
}

/** Writes each line to the pieces that `place` is in. */
async function deal(
  from: string,
  boxes: Box[],
  to: (n: number) => string,
  more: { lon: number; lat: number },
  place: (line: string) => [number, number] | undefined,
) {
  const out = boxes.map((_, n) => createWriteStream(to(n)));
  for await (const line of lines(from)) {
    const at = place(line);
    if (!at) continue;
    for (const [n, b] of boxes.entries()) {
      const [lon, lat] = at;
      if (lon < b.w - more.lon || lon >= b.e + more.lon) continue;
      if (lat < b.s - more.lat || lat >= b.n + more.lat) continue;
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
  const places = new Set<string>();
  for await (const line of lines(`${dir}/truth.tsv`)) {
    spots.push(point(line));
    places.add(line.split("\t", 5)[4] ?? "");
  }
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
  writeFileSync(`${work}/places`, `${[...places].sort().join("\n")}\n`);
  await deal(`${dir}/truth.tsv`, boxes, (n) => `${work}/${n}.tsv`, REGISTER, point);
  const objects = together(boxes);
  const slim = boxes.map((_, n) => createWriteStream(`${work}/${n}.slim`));
  for (const last of [false, true])
    for await (const line of lines(`${dir}/dump.slim`)) {
      const place = /"centroid":\[([-\d.e]+),([-\d.e]+)\]/.exec(line);
      const object = /"object_id":(\d+),"object_type":"(\w)"/.exec(line);
      if (!place || !object) continue;
      const [id, at] = [
        `${object[2]}${object[1]}`,
        [Number(place[1]), Number(place[2])] as [number, number],
      ];
      if (!last) objects.note(id, at);
      const stream = last ? slim[objects.piece(id, at)] : undefined;
      if (stream && !stream.write(`${line}\n`)) await new Promise((go) => stream.once("drain", go));
    }
  await Promise.all(slim.map((o) => new Promise((done) => o.end(done))));
  // settlements and borders are few, but needed from farther away; and the largest borders everywhere: one that is all around a
  // piece has no line near it
  const [far, large] = [`${work}/places.osm.pbf`, `${work}/large.osm.pbf`];
  const quiet = ["--no-progress", "-O"];
  const borders = ["r/admin_level=2,3,4,5,6,7", "w/admin_level=2,3,4,5,6,7"];
  const settled = ["nwr/place", "wr/boundary=administrative,postal_code"];
  run("osmium", ["tags-filter", ...quiet, `${dir}/osm.pbf`, ...settled, "-o", far]);
  run("osmium", ["tags-filter", ...quiet, far, ...borders, "-o", large]);
  for (const [n, b] of boxes.entries()) {
    const [register, dump, store] = [`${work}/${n}.tsv`, `${work}/${n}.slim`, `${work}/store`];
    const osm = `${work}/${n}.osm.pbf`;
    const parts = [large, `${work}/near.osm.pbf`, `${work}/far.osm.pbf`];
    const cut = (from: string, more: { lon: number; lat: number }, to = "") => {
      const box = [b.w - more.lon, b.s - more.lat, b.e + more.lon, b.n + more.lat].join(",");
      // whole borders, also where only a corner of them is near
      run("osmium", [
        "extract",
        "-s",
        "smart",
        "-S",
        "types=any",
        ...quiet,
        "-b",
        box,
        from,
        "-o",
        to,
      ]);
    };
    cut(`${dir}/osm.pbf`, HOUSES, parts[1]);
    cut(far, PLACES, parts[2]);
    run("osmium", ["merge", ...quiet, ...parts, "-o", osm]);
    run(`${bin}/owm-living`, ["build", osm, store, "4"]);
    const out = [`${work}/${n}.miss`, `counts=${work}/${n}.counts`, `places=${work}/places`];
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
