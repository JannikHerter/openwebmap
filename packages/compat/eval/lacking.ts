/**
 * What real projects' code names of the API that the layer doesn't have, also where no run gets to.
 *
 *   node eval/lacking.ts <summary.json of census-report.ts>
 */
import { readFileSync } from "node:fs";
import { maps } from "../src/namespace.ts";
import { readApi } from "../test/api.ts";

const [, , file] = process.argv;
if (!file) throw new Error("<summary.json>");
const { members } = JSON.parse(readFileSync(file, "utf8")) as {
  members: Array<{ name: string; projects: number; ids: string[] }>;
};

const api = readApi();
const find = (path: string) =>
  path
    .split(".")
    .reduce<unknown>((o, key) => (o as Record<string, unknown> | undefined)?.[key], maps);
/** What throws in a page when it is missing: classes, their methods, the values of enumerations. */
const lacking = new Set<string>();
for (const c of api.classes) {
  const own = find(c.name) as { prototype: object } | undefined;
  if (typeof own !== "function") for (const how of ["new ", "extends "]) lacking.add(how + c.name);
  for (const m of c.methods) if (!own || !(m in own.prototype)) lacking.add(`${c.name}.${m}`);
  for (const m of c.statics) if (!own || !(m in own)) lacking.add(`${c.name}.${m}`);
}
for (const { name, values } of api.enums)
  for (const key of Object.keys(values))
    if (!(key in ((find(name) as object | undefined) ?? {}))) lacking.add(`${name}.${key}`);

for (const { name, projects, ids } of members)
  if (lacking.has(name))
    console.log(`${String(projects).padStart(3)}  ${name}  ${ids.slice(0, 4).join(", ")}`);
