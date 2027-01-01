// how many of the places that the pack missed are now among the first five: score.mjs NAME < answers
import { readFileSync } from "node:fs";
const read = (f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.3 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 111.3);
const want = new Map(read("trial/lost.ndjson").map((q) => [q.id, q])), n = { near: [0, 0, 0], far: [0, 0, 0] };
for (const a of read(0)) {
  const q = want.get(a.id), at = [q.lon, q.lat], list = (a.results ?? []).slice(0, 5), k = q.near ? "near" : "far";
  n[k][0]++;
  if (list.some((r) => r.osm === q.want.id || (r.name === q.want.name && km([r.lon, r.lat], q.want.at) < 1))) n[k][1]++;
  // or another one that is about as near: as good for who asks
  else if (list[0] && km([list[0].lon, list[0].lat], at) < km(q.want.at, at) * 1.2) n[k][2]++;
}
console.log(process.argv[2], Object.entries(n).map(([k, [all, found, other]]) => `${k}: ${found} of ${all} found, ${other} times one as near first`).join("; "));
