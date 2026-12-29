import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { eeaReadings, eeaRows } from "./eea-readings.ts";
import type { EeaSite } from "./eea-stations.ts";

// The catalogue, decompressed columns and temporary rows live only for this poll.
const { zip, countries, now } = workerData as { zip: Uint8Array; countries: string[]; now: number };
const sites: EeaSite[] = readFileSync(new URL("./eea-stations.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
  .filter(([id]) => countries.includes(id.slice(0, 2)));
parentPort?.postMessage(eeaReadings(sites, await eeaRows(Buffer.from(zip)), now));
