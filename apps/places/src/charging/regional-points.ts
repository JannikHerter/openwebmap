import { childrenOf, parseXml, textOf, type XmlNode } from "@openwebmap/shared/xml";
import { clean } from "./fields.ts";
import { applyStates, type PointState, timeOf } from "./live-states.ts";
import { type OcpiLocation, ocpiStation } from "./ocpi.ts";
import { evseKey } from "./parse.ts";
import {
  isIn,
  MAX_AC_KW,
  type Plug,
  type Point,
  SiteCollector,
  type Station,
} from "./site-collector.ts";

type Network = "indigo" | "letel" | "greenmobility" | "evolt" | "chargyuk";
const countries = { indigo: "be", letel: "dk", greenmobility: "it", evolt: "gb", chargyuk: "gb" };

/** An operator's plugs and optional states. Drop ambiguous ids across sites. */
export class NetworkPoints {
  private readonly source: Network;
  private readonly stations: Station[] = [];
  private readonly ids = new Set<string>();
  private readonly duplicates = new Set<string>();
  private readonly states: PointState[] = [];
  newest = 0;

  constructor(source: Network) {
    this.source = source;
  }

  add(site: Station) {
    for (const { id } of site.points) {
      if (this.ids.has(id)) this.duplicates.add(id);
      this.ids.add(id);
    }
    this.stations.push(site);
  }

  report(id: string, status: string | undefined, at: number) {
    this.states.push({ id, status, at, owner: this.source });
    if (at > this.newest) this.newest = at;
  }

  finish(now: number) {
    const collector = new SiteCollector(this.source, countries[this.source]);
    for (const site of this.stations)
      collector.add({ ...site, points: site.points.filter((p) => !this.duplicates.has(p.id)) });
    const sites = collector.finish();
    if (!sites.added) throw new Error("empty charging inventory");
    if (this.source !== "chargyuk" && this.source !== "indigo") {
      if (now - this.newest > 3600_000) throw new Error("no recent charge point reports");
      applyStates(sites, this.states, now, 1);
    }
    return sites;
  }
}

const child = (node: XmlNode | undefined, name: string) =>
  node?.children.find((n) => n.name === name);
const nodes = (node: XmlNode | undefined, name: string) => (node ? childrenOf(node, name) : []);

/** INDIGO Group, Belgian DATEX II inventory. A repeated socket on one point
 * still charges one car. No occupancy, even at sites open around the clock. */
export function indigo(xml: string, now: number) {
  const payload = child(parseXml(xml), "payload");
  const creator = child(payload, "publicationCreator");
  const at = Date.parse(payload ? (textOf(payload, "publicationTime") ?? "") : "");
  if (
    payload?.attrs.type !== "egi:EnergyInfrastructureTablePublication" ||
    !creator ||
    textOf(creator, "country") !== "BE" ||
    textOf(creator, "nationalIdentifier") !== "INDIGO Group" ||
    !(at <= now && now - at <= 90 * 86_400_000)
  )
    throw new Error("unexpected or stale INDIGO inventory");
  const network = new NetworkPoints("indigo");
  network.newest = at;
  const table = child(payload, "energyInfrastructureTable");
  for (const site of nodes(table, "energyInfrastructureSite")) {
    const location = child(site, "locationReference");
    const coords = child(child(location, "pointByCoordinates"), "pointCoordinates");
    const address = child(
      child(child(location, "_pointLocationExtension"), "facilityLocation"),
      "address",
    );
    const owner = site.attrs.id;
    if (
      !owner ||
      !/^INDIGO-[A-Z0-9]+$/.test(owner) ||
      !coords ||
      !address ||
      textOf(address, "countryCode") !== "BE" ||
      child(site, "operatingHours")?.attrs.type !== "fac:OpenAllHours"
    )
      continue;
    const points: Point[] = [];
    for (const station of nodes(site, "energyInfrastructureStation")) {
      const rows = nodes(station, "refillPoint");
      if (Number(textOf(station, "numberOfRefillPoints")) !== rows.length)
        throw new Error("incomplete INDIGO station");
      for (const row of rows) {
        const id = textOf(row, "externalIdentifier");
        if (!id || !/^BEPKGE[0-9]+$/.test(id) || row.attrs.type !== "egi:ElectricChargingPoint")
          continue;
        const plugs: Plug[] = [];
        for (const c of nodes(row, "connector")) {
          const powerKw = Number(textOf(c, "maxPowerAtSocket")) / 1000;
          if (
            textOf(c, "connectorType") === "iec62196T2" &&
            textOf(c, "chargingMode") === "mode3AC3p" &&
            powerKw >= 1 &&
            powerKw <= MAX_AC_KW
          )
            plugs.push({ plug: "type2", dc: false, powerKw });
        }
        if (plugs.length) points.push({ id, plugs });
      }
    }
    const street = child(address, "addressLine");
    network.add({
      // Two different car parks in the inventory are less than 25 m apart.
      owner,
      operator: "INDIGO Group",
      name: clean(child(child(child(site, "name"), "values"), "value")?.text),
      address: clean(
        [street && textOf(street, "text"), textOf(address, "city")].filter(Boolean).join(", "),
      ),
      lngLat: [Number(textOf(coords, "longitude")), Number(textOf(coords, "latitude"))],
      points,
    });
  }
  return network;
}

function publication(xml: string, kind: string) {
  const payload = child(parseXml(xml), "payload");
  const creator = child(payload, "publicationCreator");
  if (
    payload?.attrs.type !== `aegi:EnergyInfrastructure${kind}Publication` ||
    !creator ||
    textOf(creator, "nationalIdentifier") !== "LET" ||
    textOf(creator, "country") !== "dk"
  )
    throw new Error("unexpected LetEl publication");
  return payload;
}

/** AFIR DATEX II 3.7. The snapshot time applies to all points. lastUpdated is for prices. */
export function letel(table: string, live: string, now: number) {
  const inventory = child(publication(table, "Table"), "energyInfrastructureTable");
  const status = publication(live, "Status");
  const at = Date.parse(textOf(status, "publicationTime") ?? "");
  if (!(at <= now && now - at < 10 * 60_000)) throw new Error("old LetEl publication");
  const points = new NetworkPoints("letel");
  for (const site of nodes(inventory, "energyInfrastructureSite")) {
    const coords = child(
      child(child(site, "locationReference"), "pointByCoordinates"),
      "pointCoordinates",
    );
    if (
      !coords ||
      textOf(child(site, "applicableForVehicles") ?? site, "vehicleType") !== "carOrLightVehicle"
    )
      continue;
    const lngLat: [number, number] = [
      Number(textOf(coords, "longitude")),
      Number(textOf(coords, "latitude")),
    ];
    const name = child(child(child(site, "name"), "values"), "value")?.text;
    for (const station of nodes(site, "energyInfrastructureStation")) {
      for (const point of nodes(station, "refillPoint")) {
        const id = point.attrs.id;
        const version = point.attrs.version;
        const connectors = nodes(point, "connector");
        const c = connectors[0];
        if (
          !id?.startsWith("DK*LET*E") ||
          !version ||
          !c ||
          connectors.length !== 1 ||
          textOf(point, "usageType") !== "electricVehicle" ||
          textOf(point, "currentType") !== "ac" ||
          textOf(c, "connectorType") !== "iec62196T2"
        )
          continue;
        const powerKw = Number(textOf(c, "maxPowerAtSocket")) / 1000;
        if (!(powerKw >= 1 && powerKw <= MAX_AC_KW)) continue;
        points.add({
          owner: "LET",
          operator: "LetEl / SoftControl A/S",
          name: clean(name),
          lngLat,
          points: [{ id: `${id}@${version}`, plugs: [{ plug: "type2", dc: false, powerKw }] }],
        });
      }
    }
  }
  for (const site of nodes(status, "energyInfrastructureSiteStatus"))
    for (const station of nodes(site, "energyInfrastructureStationStatus"))
      for (const point of nodes(station, "refillPointStatus")) {
        const ref = child(point, "reference")?.attrs;
        if (!ref?.id || !ref.version) continue;
        const value = textOf(point, "status");
        const state =
          value === "available"
            ? "AVAILABLE"
            : value === "charging"
              ? "CHARGING"
              : value === "outOfOrder"
                ? "OUTOFORDER"
                : undefined;
        points.report(`${ref.id}@${ref.version}`, state, at);
      }
  return points;
}

interface RouteMeasurement {
  sorigin: string;
  scode: string;
  pcode: string;
  mvalue: number;
  mvalidtime: string;
  mperiod: number;
  pmetadata: {
    accessType: string;
    accessInfo: string;
    provider: string;
    state: string;
    capacity: number;
    address: string;
    city: string;
  };
  smetadata: { outlets: { id: string; maxPower: number; outletTypeCode: string }[] };
  scoordinate: { srid: number; x: number; y: number };
  pcoordinate: { srid: number; x: number; y: number };
}

/** Route220 alone uses kW here. Other publishers send watts and some last reported in 2021. */
export function route220(file: string, now: number) {
  const { data } = JSON.parse(file) as { data: RouteMeasurement[] };
  if (data.length >= 1000) throw new Error("truncated Route220 list");
  const points = new NetworkPoints("greenmobility");
  for (const r of data) {
    const p = r.pmetadata;
    const c = r.scoordinate;
    const outlet = r.smetadata?.outlets?.[0];
    const at = timeOf(r.mvalidtime, "UTC");
    if (
      r.sorigin !== "route220" ||
      p?.provider !== "Route220" ||
      p.accessType !== "PUBLIC" ||
      p.accessInfo !== "24/7" ||
      /^\s*(cambiami|test|demo)\b/i.test(p.address) ||
      p.capacity !== 1 ||
      !outlet ||
      r.smetadata.outlets.length !== 1 ||
      !/^IT\*\w{3}\*E[\w*]+$/.test(r.pcode) ||
      outlet.id !== r.pcode ||
      r.scode !== `${r.pcode}-${outlet.id}` ||
      c?.srid !== 4326 ||
      r.pcoordinate?.srid !== 4326 ||
      c.x !== r.pcoordinate.x ||
      c.y !== r.pcoordinate.y ||
      r.mperiod !== 600 ||
      !(at <= now && now - at < 20 * 60_000)
    )
      continue;
    const kind = outlet.outletTypeCode;
    const plug =
      kind === "Type2Mennekes"
        ? "type2"
        : kind === "CCS"
          ? "ccs"
          : kind === "CHAdeMO"
            ? "chademo"
            : undefined;
    const dc = plug !== "type2";
    const powerKw = outlet.maxPower;
    if (!plug || !Number.isFinite(powerKw) || powerKw < 1 || powerKw > (dc ? 500 : MAX_AC_KW))
      continue;
    const id = evseKey(outlet.id);
    points.add({
      owner: "Route220",
      operator: "Route220",
      lngLat: [c.x, c.y],
      address: clean([p.address?.replace(/,\s*$/, ""), p.city].filter(Boolean).join(", ")),
      points: [{ id, plugs: [{ plug, powerKw, dc }] }],
    });
    const state =
      r.mvalue === 1 && p.state === "AVAILABLE"
        ? "AVAILABLE"
        : r.mvalue === 0 && p.state === "OCCUPIED"
          ? "CHARGING"
          : r.mvalue === 0 && p.state === "FAULT"
            ? "OUTOFORDER"
            : undefined;
    points.report(id, state, at);
  }
  return points;
}

const noPrices = new Map<string, never>();
interface UKLocation extends Omit<OcpiLocation, "evses"> {
  evses?: {
    uid: string;
    evse_id: string;
    status: string;
    last_updated: string;
    connectors:
      | {
          standard: string;
          power_type: string;
          max_electric_power: number;
          max_voltage: number;
          max_amperage: number;
        }[]
      | { standard: string; power_type: string; max_electric_power: number };
  }[];
}

/** Evolt calls even its Isle of Man locations GB. The UK's open data rules do not cover those. */
export function ukPage(
  points: NetworkPoints,
  source: "evolt" | "chargyuk",
  file: string,
  now: number,
) {
  const { data, status_code } = JSON.parse(file) as { data: UKLocation[]; status_code?: number };
  if (!Array.isArray(data) || status_code !== 1000) throw new Error("bad UK OCPI page");
  const evolt = source === "evolt";
  const party = evolt ? "SSM" : "CGY";
  for (const raw of data) {
    const { evses, ...loc } = raw;
    if (
      loc.publish !== true ||
      loc.country_code !== "GB" ||
      loc.party_id !== party ||
      !loc.postal_code ||
      /\b(restricted access|depot|permit holders|residents only)\b/i.test(loc.name ?? "") ||
      /^(IM|GY|JE)/i.test(loc.postal_code.trim()) ||
      !isIn("gb", [Number(loc.coordinates?.longitude), Number(loc.coordinates?.latitude)])
    )
      continue;
    const site = ocpiStation(
      { ...loc, operator: { name: evolt ? "Evolt Network" : "char.gy" } },
      () => "",
      noPrices,
    );
    if (!site) continue;
    for (const e of evses ?? []) {
      if (
        !e.uid ||
        !e.evse_id?.startsWith(`GB*${party}*E`) ||
        (evolt && e.evse_id !== `GB*SSM*E${e.uid}`)
      )
        continue;
      const at = Date.parse(e.last_updated);
      if (!/([+-]\d\d:\d\d|Z)$/.test(e.last_updated) || !(at <= now && now - at < 30 * 86400_000))
        continue;
      const id = evseKey(e.evse_id);
      let plug: Plug;
      const c = e.connectors;
      if (evolt) {
        // The API embeds a single connector object and gives power in W. The outer
        // location number differs from location_id. Only the nested EVSE identifies the plug.
        if (!c || Array.isArray(c) || !Number.isFinite(c.max_electric_power)) continue;
        const kind =
          c.standard === "type2"
            ? "type2"
            : c.standard === "ccs2"
              ? "ccs"
              : c.standard === "chademo"
                ? "chademo"
                : undefined;
        const dc = c.power_type === "DC";
        const powerKw = c.max_electric_power / 1000;
        if (
          !kind ||
          (kind === "type2" ? c.power_type !== "AC" : !dc) ||
          powerKw < 1 ||
          powerKw > (dc ? 500 : MAX_AC_KW)
        )
          continue;
        plug = { plug: kind, dc, powerKw };
        if (["PLANNED", "REMOVED"].includes(e.status)) continue;
        const status = ["SUSPENDEDEV", "SUSPENDEDEVSE", "FINISHING", "PREPARING"].includes(e.status)
          ? "CHARGING"
          : e.status === "UNAVAILABLE"
            ? "INOPERATIVE"
            : e.status === "FAULTED"
              ? "OUTOFORDER"
              : e.status;
        points.report(id, now - at < 86400_000 ? status : undefined, at);
      } else {
        // WORKING can mean occupied. This is inventory only.
        if (
          e.status !== "WORKING" ||
          !Array.isArray(c) ||
          c.length !== 1 ||
          c[0]?.standard !== "IEC_62196_T2" ||
          c[0].power_type !== "AC_1_PHASE"
        )
          continue;
        const w = c[0].max_voltage * c[0].max_amperage;
        if (!(w >= 1000 && w <= 10000)) continue;
        plug = { plug: "type2", dc: false, powerKw: Math.round(w / 100) / 10 };
      }
      site.points.push({ id, plugs: [plug] });
    }
    if (site.points.length) points.add(site);
  }
  return data.length;
}
