import type { OccupancyPublisher, OccupancyReading } from "./store.ts";

/** Sensor id → its name in the feed (checked, ids could be reassigned) and OSM way. */
const pools = new Map([
  ["SSD-2", { name: "Hallenbad Blaesi", osm: "w19844188" }],
  ["SSD-3", { name: "Hallenbad Bungertwies", osm: "w124012394" }],
  ["SSD-4", { name: "Hallenbad City", osm: "w10696509" }],
  ["SSD-5", { name: "Waermebad Kaeferberg", osm: "w31579170" }],
  ["SSD-6", { name: "Hallenbad Leimbach", osm: "w55700729" }],
  // (the stop and the bike station next to it share its name)
  ["SSD-7", { name: "Hallenbad Oerlikon", osm: "w37919724" }],
]);

function parse(csv: string): OccupancyReading[] {
  const readings: OccupancyReading[] = [];
  const [header, ...rows] = csv.trim().split(/\r?\n/);
  if (header !== "retrievaltime,name,currentfill,occupancy_icons,uid") return readings;
  for (const row of rows) {
    // The six known rows have no quoting or embedded commas. Fail closed on a format change.
    const [time, name, count, icons, id, extra] = row.split(",");
    if (!id || !name || pools.get(id)?.name !== name || extra !== undefined) continue;
    if (!count || !/^\d+$/.test(count) || !Number.isSafeInteger(Number(count))) continue;
    if (icons?.length !== 4 || !/^●+○*$/.test(icons)) continue;
    if (!time || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?[+-]\d\d:\d\d$/.test(time)) continue;
    const at = Date.parse(time.replace(" ", "T"));
    if (!Number.isFinite(at)) continue;
    const level = { value: icons.replaceAll("○", "").length, of: icons.length };
    readings.push({ id, at, count: Number(count), level });
  }
  return readings;
}

/** The city's swimming pools. Only indoor ones: the outdoor sensors keep counting in winter. */
export const zurichPools: OccupancyPublisher = {
  id: "zurich",
  feed: "zurich",
  source: "Sportamt Stadt Zürich (CC0)",
  timeZone: "Europe/Zurich",
  url: "https://data.stadt-zuerich.ch/dataset/ssd_spo_badi_aktuell/download/crowd-monitor.csv",
  intervalMs: 15 * 60_000,
  venues: new Map([...pools].map(([id, { osm }]) => [id, osm])),
  parse,
};
