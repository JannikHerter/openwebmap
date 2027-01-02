/** Extract the public Utrecht IDs from the city's CC0 P-route distribution.
 * Download and review instructions in docs/data-sources/parking.md.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { publicUtrecht } from "../src/parking/directories.ts";

const city = JSON.parse(readFileSync(process.argv[2] ?? 0, "utf8"));
const ids = publicUtrecht(city, "municipal").map((site) => site.identifier);
if (!ids.length || new Set(ids).size !== ids.length)
  throw new Error("Missing or duplicate Utrecht IDs");
writeFileSync(
  new URL("../src/parking/utrecht.json", import.meta.url),
  `${JSON.stringify(ids.sort(), null, 2)}\n`,
);
