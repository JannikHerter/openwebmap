/** Run with node after editing scripts/data/offline-regions.tsv. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { offlineRegions } from "../../../scripts/data/offline-areas.ts";

export const countriesFile = join(
  import.meta.dirname,
  "../app/src/main/java/org/openwebmap/app/core/offline/OfflineCountries.kt",
);

/** The catalogue names whole countries only. Include shared regions in each country's set. */
export function offlineCountries() {
  const groups = new Map<string, string[]>();
  const rows = offlineRegions();
  // A small neighbour can be covered in full by two overlapping regions.
  const primary = new Set(rows.map((r) => r.countries[0]));
  for (const { id, countries } of rows) {
    for (const country of countries) {
      const ids = groups.get(country) ?? [];
      ids.push(id);
      groups.set(country, ids);
    }
  }
  const lines = [...groups].flatMap(([code, ids]) =>
    ids.length < 2 || !primary.has(code)
      ? []
      : [`    "${code}" to listOf(${ids.map((id) => JSON.stringify(id)).join(", ")}),`],
  );
  return `package org.openwebmap.app.core.offline

// Generated from offline-regions.tsv by node apps/android/scripts/offline-countries.ts
internal val offlineCountries = mapOf(
${lines.join("\n")}
)
`;
}

if (import.meta.main) writeFileSync(countriesFile, offlineCountries());
