// The reports of three readings, each once. The RSS is of 14:18; the queues before it get the compass of their `cap_a`, by hand.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { directionOf, parseSct, readRoutes } from "../apps/traffic/src/sources/sct.ts";
import type { StretchItem } from "../apps/traffic/src/sources/stretches.ts";
import { child, streamRecords, textOf } from "../apps/traffic/src/xml.ts";
const at = (p: string) => new URL(p, import.meta.url);
const gz = (f: string) => (async function* () { yield gunzipSync(readFileSync(at(f))); })();
const routes = readRoutes(readFileSync(at("../apps/traffic/src/sources/catalonia-posts.txt"), "utf8"));
const dirs = new Map<string, number>();
await streamRecords(gz("1418.rss.gz"), "item", (i) => { const d = directionOf(i); if (d) dirs.set(...d); });
const more: [string, number][] = [["1535232", 0], ["1535260", 180], ["1535258", 180], ["1535255", 180], ["1535254", 180], ["1535252", 0], ["1535250", 180]];
for (const [id, d] of more) if (!dirs.has(id)) dirs.set(id, d);
const byId = new Map<string, StretchItem>();
for (const f of ["1230", "1400", "1418"])
  await streamRecords(gz(`${f}.xml.gz`), "mct2_v_afectacions_data", (r) => {
    const i = parseSct(r, routes, dirs, Date.parse(textOf(child(r, "data")) ?? "") + 60_000);
    if (i) byId.set(`${i.event.id} ${i.event.description.join()}`, i);
  });
export const items = [...byId.values()];
