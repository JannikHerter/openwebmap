// Dev check: our walking time from a point to the stops matching a filter, vs Valhalla /route.
// Usage: node scripts/walk-to.ts lat,lon [stop id filter]  (MOTIS from $MOTIS, Valhalla :8002)

import { walkAccess } from "../src/access.ts";
import { Motis } from "../src/motis.ts";
import { Valhalla } from "../src/valhalla.ts";

const [lat, lon] = (process.argv[2] as string).split(",").map(Number) as [number, number];
const filter = process.argv[3] ?? "";
const v = new Valhalla({ baseUrl: "http://127.0.0.1:8002", walkSpeed: 1.2, bikeSpeed: 4.2 });
const m = new Motis(process.env.MOTIS ?? "http://127.0.0.1:18102");
const a = await walkAccess(m, v, { lat, lon }, 900, false);
if (!a) throw new Error("no access");
console.log("tree edges", a.tree.n, "stops", a.stops.size);
const all = await m.stopsNear({ lat, lon }, 1080);
for (const s of all.filter((s) => s.stopId.includes(filter))) {
  const w = a.stops.get(s.stopId);
  const r = await v.route({ lat, lon }, s, "pedestrian");
  const re = a.tree.snap(s.lat, s.lon);
  console.log(
    s.stopId,
    s.name,
    "tree",
    w
      ? Math.round(w.timeS)
      : `- (snap ${re ? `${Math.round(re.timeS)}s snapM ${Math.round(re.snapM)}` : "none"})`,
    "route",
    r ? Math.round(r.timeS) : "-",
    r ? Math.round(r.distM) : "",
  );
}
