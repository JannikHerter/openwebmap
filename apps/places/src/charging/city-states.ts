import type { ChargeLocation, PlugType } from "@openwebmap/shared";
import { OcpdbSites } from "./ocpdb-sites.ts";
import { cellId, cellX, cellY, type PackedLocations } from "./packed.ts";
import { evseKey } from "./parse.ts";

/** Reports kept separately from both national inventories, including their disk caches. */
interface Report {
  id: string;
  lon: number;
  lat: number;
  plug: PlugType;
  free: boolean;
  at: number;
}

const DAY = 86_400_000;

export class CityStates {
  readonly source: "belib" | "hamburg";
  private readonly reports = new Map<string, Report>();
  private readonly cells = new Set<number>();
  newest = 0;

  constructor(source: "belib" | "hamburg", reports: Report[], now: number) {
    this.source = source;
    for (const r of reports) {
      if (!(r.at <= now && now - r.at < DAY && Number.isFinite(r.lon) && Number.isFinite(r.lat)))
        continue;
      this.reports.set(r.id, r);
      this.newest = Math.max(this.newest, r.at);
      // The national register may place the same charger across the cell boundary.
      for (let x = -1; x <= 1; x++)
        for (let y = -1; y <= 1; y++) this.cells.add(cellId(cellX(r.lon) + x, cellY(r.lat) + y));
    }
    if (now - this.newest > 30 * 60_000) throw new Error("no recent charge point reports");
  }

  get size() {
    return this.reports.size;
  }

  /** Never guess the mapping of point ids to different socket groups in a register row. */
  supplement(sites: PackedLocations, row: number, text: string): string {
    const lon = sites.lon(row);
    const lat = sites.lat(row);
    if (!this.cells.has(cellId(cellX(lon), cellY(lat)))) return text;
    const ids = sites.evseIdsOf(row);
    if (!ids?.length || !this.reports.has(ids[0] ?? "")) return text;
    const loc = JSON.parse(text) as ChargeLocation;
    const [group] = loc.connectors;
    if (
      loc.updated ||
      loc.connectors.length !== 1 ||
      !group ||
      group.total !== ids.length ||
      new Set(ids).size !== ids.length
    )
      return text;
    const kx = Math.cos((lat * Math.PI) / 180) * 111320;
    let available = 0;
    let newest = 0;
    for (const id of ids) {
      const r = this.reports.get(id);
      if (
        !r ||
        r.plug !== group.plug ||
        (sites instanceof OcpdbSites && sites.conflicts(id, row, r.free, r.at)) ||
        Math.hypot((lon - r.lon) * kx, (lat - r.lat) * 110540) > 50
      )
        return text;
      if (r.free) available++;
      newest = Math.max(newest, r.at);
    }
    group.available = available;
    loc.updated = new Date(newest).toISOString();
    loc.source = this.source;
    return JSON.stringify(loc);
  }
}

interface Stream {
  name?: string;
  properties?: { current?: string; connectorType?: string };
  observedArea?: { type: string; coordinates: [number, number] };
  Thing?: { properties?: { assetID?: string } };
  Observations?: { result: string; phenomenonTime: string }[];
}

export function hamburg(file: string, now: number): CityStates {
  const page = JSON.parse(file) as { "@iot.count": number; value: Stream[] };
  if (page.value.length !== page["@iot.count"]) throw new Error("incomplete Hamburg datastreams");
  const reports: Report[] = [];
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  for (const s of page.value) {
    const id = /^Ladepunkt (DE\*\w{3}\*E\w+\*\w+)$/.exec(s.name ?? "")?.[1];
    if (id) {
      const key = evseKey(id);
      if (ids.has(key)) duplicates.add(key);
      ids.add(key);
    }
    const asset = s.Thing?.properties?.assetID;
    const point = s.observedArea;
    const o = s.Observations?.[0];
    if (!id || !asset || !id.startsWith(`${asset}*`) || !o || point?.type !== "Point") continue;
    const { current, connectorType } = s.properties ?? {};
    const ac =
      current === "AC" && (connectorType === "S_TYPE_2" || connectorType === "S_TYPE_2_CEE_7_7");
    if (!ac && !(current === "DC" && connectorType === "C_CCS_2")) continue;
    if (
      ![
        "AVAILABLE",
        "CHARGING",
        "SUSPENDEDEV",
        "SUSPENDEDEVSE",
        "FINISHING",
        "PREPARING",
        "FAULTED",
        "UNAVAILABLE",
        "RESERVED",
      ].includes(o.result)
    )
      continue;
    reports.push({
      id: evseKey(id),
      lon: point.coordinates[0],
      lat: point.coordinates[1],
      plug: ac ? "type2" : "ccs",
      free: o.result === "AVAILABLE",
      at: Date.parse(o.phenomenonTime),
    });
  }
  return new CityStates(
    "hamburg",
    reports.filter((r) => !duplicates.has(r.id)),
    now,
  );
}

interface ParisPoint {
  id_pdc_local: string;
  id_pdc_itinerance: string;
  statut_pdc: string;
  condition_acces: string;
  station_deux_roues: string;
  prise_type_2: string;
  prise_type_combo_ccs: string;
  prise_type_chademo: string;
  coordonneesxy?: { lon: number; lat: number };
}
interface ParisStatus {
  id_pdc: string;
  statut_pdc: string;
  last_updated: string;
  coordonneesxy?: { lon: number; lat: number };
}

/** Paris's local id is also the national roaming id with stars. Check both before using it. */
export function belib(sites: string, states: string, now: number): CityStates {
  const inventory = JSON.parse(sites) as ParisPoint[];
  const byId = new Map<string, ParisPoint>();
  const seen = new Set<string>();
  for (const p of inventory) {
    const id = p.id_pdc_itinerance;
    if (!id) continue;
    if (seen.has(id)) {
      byId.delete(id);
      continue;
    }
    seen.add(id);
    if (
      p.id_pdc_local &&
      evseKey(p.id_pdc_local) === id &&
      p.statut_pdc === "En service" &&
      p.condition_acces === "Accès libre" &&
      p.station_deux_roues === "False" &&
      p.prise_type_2 === "True" &&
      p.prise_type_combo_ccs === "False" &&
      p.prise_type_chademo === "False"
    )
      byId.set(id, p);
  }
  const reports: Report[] = [];
  const liveIds = new Set<string>();
  for (const s of JSON.parse(states) as ParisStatus[]) {
    if (!s.id_pdc) continue;
    const id = evseKey(s.id_pdc);
    if (liveIds.has(id)) byId.delete(id);
    liveIds.add(id);
    const p = byId.get(id);
    const pos = p?.coordonneesxy;
    if (
      !pos ||
      p?.id_pdc_local !== s.id_pdc ||
      pos.lon !== s.coordonneesxy?.lon ||
      pos.lat !== s.coordonneesxy.lat
    )
      continue;
    if (!["Disponible", "Occupé (en charge)", "Réservé", "En maintenance"].includes(s.statut_pdc))
      continue;
    reports.push({
      id,
      lon: pos.lon,
      lat: pos.lat,
      plug: "type2",
      free: s.statut_pdc === "Disponible",
      at: Date.parse(s.last_updated),
    });
  }
  return new CityStates(
    "belib",
    reports.filter((r) => byId.has(r.id)),
    now,
  );
}
