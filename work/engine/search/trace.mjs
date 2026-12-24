// One request per question of a JSONL set, its stderr lines with DBG: node trace.mjs PACK SET.jsonl [limits]
import { readFileSync } from "node:fs"; import { spawnSync } from "node:child_process";
const [, , pack, set, ...limits] = process.argv, S = new URL(".", import.meta.url).pathname;
for (const l of readFileSync(set, "utf8").trim().split("\n")) { const q = JSON.parse(l);
  const r = spawnSync(`${S}/../target-search/ask/release/search-pack`, ["ask", "--pack", pack, `/api?${new URLSearchParams(q.params)}`, ...limits], { encoding: "utf8" });
  const all = r.stdout + r.stderr, seen = [...new Set(all.split("\n").filter((x) => x.includes("DBG")))];
  console.log(`\n# ${q.params.q}   [${q.right}]${q.params.lon ? " map" : ""}  ${/round_trips: \d+/.exec(all)} ${/ bytes: \d+/.exec(all)}`); for (const x of seen) console.log(x.slice(0, 700)); }
