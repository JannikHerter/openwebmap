import { appendFileSync, closeSync, openSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { OcpdbSites } from "./ocpdb-sites.ts";

/** Write the sites in slices so requests can be answered in between. */
export async function writeSites(file: string, sites: OcpdbSites, prefix: string): Promise<void> {
  const fd = openSync(file, "w");
  try {
    appendFileSync(fd, prefix);
    for (let i = 0; i < sites.order.length; i += 500) {
      const rows = Array.from(sites.order.subarray(i, i + 500), (row) => sites.siteJson(row));
      appendFileSync(fd, `${i ? "," : ""}${rows.join(",")}`);
      await nextTurn();
    }
    appendFileSync(fd, "]}");
  } finally {
    closeSync(fd);
  }
}
