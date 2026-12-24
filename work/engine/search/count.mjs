// How many of a set's requests have results: node count.mjs SET.jsonl URL
import { readFileSync } from "node:fs";
const rows = readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
let n = 0;
for (const r of rows) {
  const a = await (await fetch(`${process.argv[3]}${r.path}?${new URLSearchParams(r.params)}`)).json();
  if (a.features?.length) n++;
}
console.log(n, "of", rows.length, "have results");
