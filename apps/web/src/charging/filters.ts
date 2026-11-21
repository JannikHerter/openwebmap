/** Filters for the charging list, read from the OSM tags of each station. */
export type ChargerFilter = "type2" | "ccs" | "chademo" | "fast";

export const FAST_CHARGING_KW = 50;

const PLUG_TAGS: Record<Exclude<ChargerFilter, "fast">, string[]> = {
  type2: ["socket:type2", "socket:type2_cable"],
  ccs: ["socket:type2_combo"],
  chademo: ["socket:chademo"],
};

function hasSocket(value: string | undefined): boolean {
  return value !== undefined && value !== "no" && value !== "0";
}

/** "50 kW", "22kW", "150" → kW; "3 x 22 kW" counts per plug. */
function kilowatts(value: string): number {
  let best = 0;
  for (const part of value.split(";")) {
    const m = /(\d+(?:[.,]\d+)?)\s*(kw|w)?\s*$/i.exec(part.trim());
    if (!m?.[1]) continue;
    const n = Number(m[1].replace(",", "."));
    best = Math.max(best, m[2]?.toLowerCase() === "w" ? n / 1000 : n);
  }
  return best;
}

export function maxPowerKw(tags: Record<string, string>): number {
  let best = 0;
  for (const [key, value] of Object.entries(tags)) {
    if (key === "charging_station:output" || /^socket:[^:]+:output$/.test(key))
      best = Math.max(best, kilowatts(value));
  }
  return best;
}

/**
 * Any of the chosen plugs, and at least fast-charging power if asked for. Stations that don't
 * state their plugs or power are hidden while such a filter is on.
 */
export function matchesCharger(
  tags: Record<string, string> | undefined,
  filters: ReadonlySet<ChargerFilter>,
): boolean {
  if (!filters.size) return true;
  if (!tags) return false;
  if (filters.has("fast") && maxPowerKw(tags) < FAST_CHARGING_KW) return false;
  const plugs = (["type2", "ccs", "chademo"] as const).filter((p) => filters.has(p));
  return !plugs.length || plugs.some((p) => PLUG_TAGS[p].some((key) => hasSocket(tags[key])));
}
