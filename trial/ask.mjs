// questions.ndjson as input of `search-pack answer`: every 4th, those of several words also while their end is being typed
import { readFileSync } from "node:fs";
const all = readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l));
all.forEach((q, i) => {
  if (i % 4 || /as the server: sight/.test(q.kind)) return;
  const p = Object.fromEntries(new URLSearchParams(q.path.split("?")[1])), o = { lang: "en", limit: 8 };
  for (const k of ["lon", "lat", "zoom"]) if (p[k]) o[k] = +p[k];
  console.log(JSON.stringify({ id: `${i}`, q: p.q, ...o }));
  // an address or a name with its town, a map 5 km away, the last word half typed
  if (/^(address|number first|name \+ town)$/.test(q.kind) && q.want.at) {
    const last = p.q.split(" ").at(-1), cut = Math.floor([...last].length / 2);
    if (cut) console.log(JSON.stringify({ id: `${i}-typing`, q: [...p.q].slice(0, -cut).join(""), ...o, lon: +(q.want.at[0] + 0.05).toFixed(3), lat: +(q.want.at[1] + 0.03).toFixed(3), zoom: 12 }));
  }
});
