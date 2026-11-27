// Dev check: walking time to each stop MOTIS with its own street graph (osr, :18101) used, vs
// ours with a MOTIS without it (:18102). Usage: node scripts/walkcmp.ts trips.json [n]
// (trips: [{frm: [lat, lon], to: [lat, lon], a: …}], see docs/data-sources/transit.md#streets)
import { readFileSync } from "node:fs";
import { ceilMinutes, walkAccess } from "../src/access.ts";
import { Motis } from "../src/motis.ts";
import { Valhalla } from "../src/valhalla.ts";

const rows = JSON.parse(readFileSync(process.argv[2] as string, "utf8")) as Array<{
  frm: [number, number];
  to: [number, number];
  a: unknown;
}>;
const v = new Valhalla({ baseUrl: "http://127.0.0.1:8002", walkSpeed: 1.2, bikeSpeed: 4.2 });
const m = new Motis("http://127.0.0.1:18102");
const diffs: number[] = [];
let missing = 0;
for (const r of rows.slice(0, Number(process.argv[3] ?? 80))) {
  if (!r.a) continue;
  const q = new URLSearchParams({
    fromPlace: r.frm.join(","),
    toPlace: r.to.join(","),
    time: "2026-12-02T07:30:00Z",
    numItineraries: "5",
    searchWindow: "3600",
    detailedTransfers: "false",
    maxPreTransitTime: "900",
    maxPostTransitTime: "900",
  });
  const a = (await (await fetch(`http://127.0.0.1:18101/api/v6/plan?${q}`)).json()) as {
    itineraries: Array<{
      legs: Array<{
        mode: string;
        duration: number;
        from: { stopId?: string };
        to: { stopId?: string };
      }>;
    }>;
  };
  const [fa, ta] = await Promise.all([
    walkAccess(m, v, { lat: r.frm[0], lon: r.frm[1] }, 900, false),
    walkAccess(m, v, { lat: r.to[0], lon: r.to[1] }, 900, true),
  ]);
  const seen = new Set<string>();
  for (const it of a.itineraries) {
    const first = it.legs[0];
    const last = it.legs[it.legs.length - 1];
    for (const [leg, acc, id] of [
      [first, fa, first?.to.stopId],
      [last, ta, last?.from.stopId],
    ] as const) {
      if (leg?.mode !== "WALK" || !id || seen.has(`${acc === fa}${id}`)) continue;
      seen.add(`${acc === fa}${id}`);
      const w = acc?.stops.get(id);
      if (w) diffs.push((ceilMinutes(w.timeS) - leg.duration) / 60);
      else missing++;
    }
  }
}
diffs.sort((x, y) => x - y);
const mean = diffs.reduce((s, x) => s + x, 0) / diffs.length;
console.log(
  `n ${diffs.length} missing ${missing} mean ${mean.toFixed(2)} min, ours>osr ${diffs.filter((d) => d > 0).length} ours<osr ${diffs.filter((d) => d < 0).length} equal ${diffs.filter((d) => d === 0).length}`,
);
console.log("lowest", diffs.slice(0, 6).join(" "), "highest", diffs.slice(-6).join(" "));
