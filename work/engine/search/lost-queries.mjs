// The holdout queries the server answers in the first five and a pack doesn't, as an eval set with ids of its own: lost-queries.mjs NAME
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const S = dirname(fileURLToPath(import.meta.url)), name = process.argv[2];
const D = "/home/jannikh/.t3/projects/openwebmap/data";
for (const k of [2, 3]) {
  const at5 = (f, e) => new Map(JSON.parse(readFileSync(`${S}/${f}${k}-report.json`)).results.map((r) => [r.id, r.engines[e].at5]));
  const server = at5("all", "server"), pack = at5(name, "pack");
  for (const line of readFileSync(`${D}/geocoder-holdout${k}/holdout${k}.jsonl`, "utf8").trim().split("\n")) {
    const x = JSON.parse(line);
    if (server.get(x.id) && !pack.get(x.id)) console.log(JSON.stringify({ ...x, id: `${k}-${x.id}` }));
  }
}
