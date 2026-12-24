// Moonshot 11's open lost questions against a pack: open-lost.mjs PACK
import { readFileSync } from "node:fs"; import { spawnSync } from "node:child_process";
const S = new URL(".", import.meta.url).pathname; let found = 0, n = 0;
for (const l of readFileSync(`${S}/../../truth/search/slips-open-lost.txt`, "utf8").split("\n")) { const m = /'(.*)' \| meant '(.*)' \| server place (\d)/.exec(l); if (!m) continue; n++;
  const r = spawnSync(`${S}/../target-search/ask/release/search-pack`, ["ask", "--pack", process.argv[2], `/api?${new URLSearchParams({ q: m[1], limit: "5", lang: "de" })}`], { encoding: "utf8" }).stdout;
  const top = r.split("\n").filter((x) => x.startsWith("[")).slice(0, 5).map((x) => { const p = JSON.parse(x.slice(x.indexOf("{"))); return [p.name ?? `${p.street ?? ""} ${p.housenumber ?? ""}`, p.city].filter(Boolean).join(", "); });
  console.log(`${m[1]}  [${m[2]}]  -> ${top.slice(0, 3).join(" ; ")}`); }
