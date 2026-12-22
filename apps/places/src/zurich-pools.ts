import type { PoolOccupancy } from "@openwebmap/shared";
import { OccupancyHistory } from "./occupancy-history.ts";

// Sportamt Stadt Zürich (CC0). Only indoor pools: outdoor sensors keep counting in winter.
const URL = "https://data.stadt-zuerich.ch/dataset/ssd_spo_badi_aktuell/download/crowd-monitor.csv";
const INTERVAL = 15 * 60_000;
const pools = new Map([
  ["SSD-2", "Hallenbad Blaesi"],
  ["SSD-3", "Hallenbad Bungertwies"],
  ["SSD-4", "Hallenbad City"],
  ["SSD-5", "Waermebad Kaeferberg"],
  ["SSD-6", "Hallenbad Leimbach"],
  ["SSD-7", "Hallenbad Oerlikon"],
]);

type Reading = NonNullable<PoolOccupancy["live"]>;

export function poolReadings(csv: string, now: number): Map<string, Reading> {
  const readings = new Map<string, Reading>();
  const [header, ...rows] = csv.trim().split(/\r?\n/);
  if (header !== "retrievaltime,name,currentfill,occupancy_icons,uid") return readings;
  for (const row of rows) {
    // The six known rows have no quoting or embedded commas. Fail closed on a format change.
    const [time, name, count, icons, id, extra] = row.split(",");
    if (!id || !name || pools.get(id) !== name || extra !== undefined) continue;
    if (!count || !/^\d+$/.test(count) || !Number.isSafeInteger(Number(count))) continue;
    if (icons?.length !== 4 || !/^●+○*$/.test(icons)) continue;
    if (!time || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?[+-]\d\d:\d\d$/.test(time)) continue;
    const ms = Date.parse(time.replace(" ", "T"));
    if (!Number.isFinite(ms) || ms > now || now - ms >= 2 * INTERVAL) continue;
    readings.set(id, {
      updated: new Date(ms).toISOString(),
      count: Number(count),
      level: icons.replaceAll("○", "").length,
    });
  }
  return readings;
}

export class ZurichPools {
  private readonly latest = new Map<string, Reading>();
  readonly history: OccupancyHistory;

  constructor(file?: string) {
    this.history = new OccupancyHistory(file, "pool");
  }

  ingest(csv: string, now = Date.now()): void {
    const readings = poolReadings(csv, now);
    if (!readings.size) throw new Error("no fresh indoor pool readings");
    for (const [id, reading] of readings) {
      if ((this.latest.get(id)?.updated ?? "") >= reading.updated) continue;
      this.latest.set(id, reading);
      this.history.recordCount(id, reading.count, Date.parse(reading.updated));
    }
  }

  snapshot(now = Date.now()): Record<string, PoolOccupancy> {
    const result: Record<string, PoolOccupancy> = {};
    for (const id of pools.keys()) {
      const last = this.latest.get(id);
      const live = last && now - Date.parse(last.updated) < 2 * INTERVAL ? last : undefined;
      const typical = this.history.typical(id, now);
      if (live || typical) result[id] = { live, typical };
    }
    return result;
  }

  start(userAgent: string, log: (msg: string) => void): void {
    this.history.start(log);
    const poll = async () => {
      try {
        const res = await fetch(URL, {
          headers: { "User-Agent": userAgent },
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.ingest(await res.text());
      } catch (err) {
        log(`Zürich pools: ${String(err)}`);
      }
    };
    void poll();
    setInterval(poll, INTERVAL).unref();
  }
}
