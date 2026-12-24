import { gzipSync } from "node:zlib";
import type { WireRequest, WireResponse } from "../sim/network.ts";
import type { Random } from "../sim/random.ts";
import { type Closure, stretches, toLocal } from "./plan.ts";
import { type Edge, type Graph, lonLat, type Spot } from "./roads.ts";
import { json } from "./router.ts";
import { along, type Truth } from "./truth.ts";

/** A detector in the road, or a stretch whose travel time is measured. */
interface Site {
  id: string;
  edges: Edge[];
  cut: [number, number];
  /** Every sensor lies a little, always the same way: 1.05 = 5 % too fast. */
  bias: number;
  /** Not measuring any more: the last value stays with its old time (or none comes). */
  dead?: "stuck" | "nodata";
}

const xml = (text: string): WireResponse => ({
  status: 200,
  headers: { "content-type": "application/x-gzip" },
  body: new Uint8Array(gzipSync(text)),
});
const MIN = 60_000;
const two = (n: number) => String(n).padStart(2, "0");
/** "19.11.26" and "20:00" of a wall clock. */
const day = (wall: number) => {
  const d = new Date(wall);
  return `${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)}.${two(d.getUTCFullYear() % 100)}`;
};
const clock = (wall: number) => {
  const d = new Date(wall);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
};
const WEEKDAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];

/**
 * The publishers: what they answer at any time follows from the truth, in their real formats and
 * with their habits. They know nothing of our services.
 */
export class Feeds {
  private readonly truth: Truth;
  private readonly loops: Site[] = [];
  private readonly routes: Site[] = [];
  private readonly noise: Random;
  /** How far the publisher's clock is off. */
  private readonly skew: number;

  constructor(truth: Truth, graph: Graph, random: Random) {
    this.truth = truth;
    this.noise = random.fork("noise");
    const clock = random.fork("clock");
    this.skew = clock.chance(0.3) ? clock.pick([-2, -1, 1, 2]) * MIN : 0;
    const roads = stretches(graph);
    const dead = random.fork("dead");
    const place = random.fork("sites");
    const lie = random.fork("bias");
    for (const line of roads.motorway)
      for (const edge of line) {
        if (edge.way.country !== "NL" || edge.lengthM < 300) continue;
        const broken = dead.chance(0.08) && { dead: dead.pick(["stuck", "nodata"] as const) };
        this.loops.push({
          id: `RWS01_MONIBAS_${edge.way.id}_${edge.key.replace("/", "_")}`,
          edges: [edge],
          cut: [0.05, 0.95],
          bias: lie.between(0.97, 1.06),
          ...broken,
        });
      }
    for (const line of roads.nl)
      for (let i = 0; i < line.length; i += 2) {
        const edges = line.slice(i, i + 2);
        const first = edges[0] as Edge;
        if (edges.some((e) => e.way.id !== first.way.id) && place.chance(0.3)) edges.length = 1;
        this.routes.push({
          id: `PUT03_${first.key.replace("/", "_")}`,
          edges,
          cut: [0.02, 0.98],
          // cars that report their position miss some of the waiting
          bias: lie.between(0.98, 1.12),
          ...(dead.chance(0.05) && { dead: "stuck" as const }),
        });
      }
  }

  /** By edge: when a feed last had no usable value for its road. */
  readonly gaps = new Map<string, number>();

  /** By edge: the share of its free speed that a sensor says is driven there at a time. */
  slowed(at: number): Map<string, number> {
    const out = new Map<string, number>();
    for (const { edges, dead, cut } of [...this.loops, ...this.routes]) {
      if (dead) continue;
      const time = (speed: (e: Edge) => number) =>
        edges.reduce((sum, e) => sum + e.lengthM / speed(e), 0);
      const ratio = time((e) => e.speedKph) / time((e) => this.truth.speed(e.key, at));
      for (const e of edges) out.set(e.key, Math.min(ratio, out.get(e.key) ?? cut[1]));
    }
    return out;
  }

  /** What every id of a closure's records has in it. */
  idOf(closure: Closure): string {
    return closure.publisher === "autobahn" ? `2026-0${closure.id}` : `RWS01_${closure.id}`;
  }

  /** The same answer without its items: valid, and wrong. */
  empty(request: WireRequest, answer: WireResponse): WireResponse {
    const { pathname } = new URL(request.url);
    const service = /services\/(\w+)$/.exec(pathname)?.[1];
    if (service) return json({ [service]: [] });
    if (pathname.includes("afsluitingen")) return xml(container(""));
    if (/speed|traveltime/.test(pathname)) return xml(soap("MeasuredDataPublication", ""));
    return answer;
  }

  // --- Autobahn GmbH ----------------------------------------------------------------------

  autobahn(request: WireRequest, now: number): WireResponse {
    const { pathname } = new URL(request.url);
    if (pathname === "/o/autobahn/") return json({ roads: ["A1", "A31"] });
    const [, road, service] = /^\/o\/autobahn\/([^/]+)\/services\/(\w+)$/.exec(pathname) ?? [];
    if (!road) return json({ error: "not found" }, 404);
    if (road !== "A1") return json({ [service as string]: [] });
    if (service === "warning") return json({ warning: this.warnings(now) });
    if (service === "closure") return json({ closure: this.closures(now) });
    return json({ [service as string]: [] });
  }

  private item(id: string, line: Spot[], more: object) {
    const points = line.map(lonLat);
    const [lon, lat] = points[0] as [number, number];
    return {
      identifier: id,
      icon: "101",
      isBlocked: "false",
      future: false,
      extent: "",
      point: `${lat},${lon}`,
      title: "A1 | Groß Süderbüren - Emsaue",
      subtitle:
        (line[0]?.[0] ?? 0 < (line.at(-1)?.[0] ?? 0)) ? " Hengelo -> Emsaue" : " Emsaue -> Hengelo",
      coordinate: { lat, long: lon },
      geometry: { type: "LineString", coordinates: points },
      routeRecommendation: [],
      footer: [],
      lorryParkingFeatureIcons: [],
      ...more,
    };
  }

  private shown(publisher: Closure["publisher"], now: number): Closure[] {
    return this.truth.closures.filter(
      (c) => c.publisher === publisher && c.shown[0] <= now && now < c.shown[1],
    );
  }

  private closures(now: number): object[] {
    return this.shown("autobahn", now).flatMap((c) => {
      const windows = c.windows as Array<[number, number]>;
      const local = windows.map(([a, b]) => [toLocal(a), toLocal(b)] as [number, number]);
      const [from, to] = [local[0] as [number, number], local.at(-1) as [number, number]];
      const description: string[] = [];
      if (c.form === "span")
        description.push(
          "Zeitraum dieser Bauphase:",
          `Beginn: ${day(from[0])} um ${clock(from[0])} Uhr`,
          `Ende: ${day(to[1])} um ${clock(to[1])} Uhr`,
        );
      if (c.form === "nights")
        description.push(
          "Die Baustelle ist zu folgenden Zeiträumen gültig:",
          ...local.map(([a, b]) => `${day(a)} von ${clock(a)} bis ${clock(b)} Uhr`),
        );
      if (c.form === "rule") {
        const days = [...new Set(local.map(([a]) => WEEKDAYS[new Date(a).getUTCDay()]))];
        const names = `${days.slice(0, -1).join(", ")} und ${days.at(-1)}`;
        description.push(
          `Jeden ${names} zwischen dem ${day(from[0])} und dem ${day(to[0])} von ${clock(from[0])} bis ${clock(from[1])} Uhr.`,
        );
      }
      description.push("", "A1: zwischen AS Süd und AS Nord", "", "A1 Sperrung Richtungsfahrbahn");
      const make = (id: string) =>
        this.item(
          `${id}--vi-bs.${new Date(windows[0]?.[0] ?? 0).toISOString()}.de0`,
          this.truth.line(c),
          {
            display_type: "CLOSURE",
            future: c.form !== "none" && !windows.some(([a, b]) => a <= now && now < b),
            description,
          },
        );
      const own = this.idOf(c);
      return c.twin ? [make(own), make(`${own}b`)] : [make(own)];
    });
  }

  private warnings(now: number): object[] {
    const out: object[] = [];
    for (const jam of this.truth.jams) {
      const edges = jam.edges.map((key) => this.truth.edge(key));
      const first = edges[0] as Edge;
      if (first.way.roadClass !== "motorway" || first.way.country !== "DE") continue;
      // the police hear of it some minutes later, and of its end too
      const at = now - 4 * MIN;
      const speed = this.truth.speed(first.key, at);
      if (at < jam.from || speed > first.speedKph * 0.7) continue;
      const wall = toLocal(jam.from);
      out.push(
        this.item(
          `POL--${jam.id}.${new Date(jam.from).toISOString()}.de0`,
          along(edges, [0.2, 0.8]),
          {
            display_type: "WARNING",
            startTimestamp: new Date(jam.from).toISOString(),
            delayTimeValue: "9",
            abnormalTrafficType: "STATIONARY_TRAFFIC",
            averageSpeed: String(Math.round(speed)),
            source: "police",
            description: [`Beginn: ${day(wall)} um ${clock(wall)} Uhr`, "", "- Stau"],
          },
        ),
      );
    }
    return out;
  }

  // --- NDW --------------------------------------------------------------------------------

  ndw(request: WireRequest, now: number): WireResponse {
    switch (new URL(request.url).pathname) {
      case "/measurement_current.xml.gz":
        return xml(this.siteTable());
      case "/trafficspeed.xml.gz":
        return xml(this.speeds(now));
      case "/traveltime.xml.gz":
        return xml(this.travelTimes(now));
      case "/tijdelijke_verkeersmaatregelen_afsluitingen.xml.gz":
        return xml(this.measures(now));
      default:
        return { status: 403, headers: {}, body: new Uint8Array() };
    }
  }

  private siteTable(): string {
    const at = (tag: string, spot: Spot) => {
      const [lon, lat] = lonLat(spot);
      return `<${tag}><latitude>${lat}</latitude><longitude>${lon}</longitude></${tag}>`;
    };
    const loops = this.loops.map(({ id, edges, cut }) => {
      const line = along(edges, cut);
      const offset = Math.round((edges[0] as Edge).lengthM * 0.45);
      return `<measurementSiteRecord id="${id}" version="1"><measurementSiteLocation xsi:type="Point"><pointExtension><openlrExtendedPoint><openlrPointLocationReference><openlrPointAlongLine><openlrPositiveOffset>${offset}</openlrPositiveOffset><openlrLocationReferencePoint>${at("openlrCoordinate", line[0] as Spot)}</openlrLocationReferencePoint><openlrLastLocationReferencePoint>${at("openlrCoordinate", line.at(-1) as Spot)}</openlrLastLocationReferencePoint></openlrPointAlongLine></openlrPointLocationReference></openlrExtendedPoint></pointExtension></measurementSiteLocation></measurementSiteRecord>`;
    });
    const routes = this.routes.map(({ id, edges, cut }) => {
      const parts = edges.map((edge, i) => {
        const line = along([edge], [i === 0 ? cut[0] : 0, i === edges.length - 1 ? cut[1] : 1]);
        return `<locationContainedInItinerary index="${i}"><location xsi:type="Linear"><supplementaryPositionalDescription><affectedCarriagewayAndLanes><carriageway>mainCarriageway</carriageway><lengthAffected>${edge.lengthM.toFixed(3)}</lengthAffected></affectedCarriagewayAndLanes></supplementaryPositionalDescription><linearExtension><linearByCoordinatesExtension><linearCoordinatesStartPoint>${at("pointCoordinates", line[0] as Spot)}</linearCoordinatesStartPoint><linearCoordinatesEndPoint>${at("pointCoordinates", line.at(-1) as Spot)}</linearCoordinatesEndPoint></linearByCoordinatesExtension></linearExtension></location></locationContainedInItinerary>`;
      });
      return `<measurementSiteRecord id="${id}" version="1"><measurementSiteName><values><value lang="nl">Route ’s-Graven &amp; zo</value></values></measurementSiteName><measurementSiteLocation xsi:type="ItineraryByIndexedLocations">${parts.join("")}</measurementSiteLocation></measurementSiteRecord>`;
    });
    return soap(
      "MeasurementSiteTablePublication",
      `<measurementSiteTable id="NDW01_MT" version="1">${[...loops, ...routes].join("")}</measurementSiteTable>`,
    );
  }

  /** When a value published now was measured. */
  private measuredAt(site: Site, now: number): number {
    if (site.dead === "stuck") return this.truth.plan.start - 400 * 24 * 60 * MIN;
    return Math.floor(now / MIN) * MIN - 2 * MIN;
  }

  private speeds(now: number): string {
    const values = this.loops.map((site) => {
      const at = this.measuredAt(site, now);
      const key = (site.edges[0] as Edge).key;
      let silent = 0;
      const lanes = [0, 1].map((lane) => {
        const r = this.noise.fork(`${site.id}|${lane}|${at}`);
        // nobody passed, or the loop is broken
        const nothing = site.dead === "nodata" || r.chance(0.04);
        if (nothing && ++silent === 2) this.gaps.set(key, now);
        const speed =
          site.dead === "stuck" ? 9 : this.truth.speed(key, at) * site.bias * r.between(0.95, 1.05);
        return `<measuredValue index="${2 * lane + 1}"><measuredValue><basicData xsi:type="TrafficFlow"><vehicleFlow><vehicleFlowRate>${nothing ? 0 : 720}</vehicleFlowRate></vehicleFlow></basicData></measuredValue></measuredValue><measuredValue index="${2 * lane + 2}"><measuredValue><basicData xsi:type="TrafficSpeed"><averageVehicleSpeed numberOfInputValuesUsed="${nothing ? 0 : 12}"><speed>${nothing ? -1 : speed.toFixed(0)}</speed></averageVehicleSpeed></basicData></measuredValue></measuredValue>`;
      });
      return this.measurement(site.id, at, lanes.join(""));
    });
    return soap("MeasuredDataPublication", values.join(""));
  }

  private travelTimes(now: number): string {
    const values = this.routes.map((site) => {
      const at = this.measuredAt(site, now);
      const seconds = (speed: (edge: Edge) => number) =>
        site.edges.reduce((sum, e) => sum + (e.lengthM / speed(e)) * 3.6, 0);
      const r = this.noise.fork(`${site.id}|${at}`);
      const free = seconds((e) => e.speedKph);
      const now_ = site.dead ? free * 9 : seconds((e) => this.truth.speed(e.key, at));
      const poor = r.chance(0.05);
      if (poor) for (const { key } of site.edges) this.gaps.set(key, now);
      const quality = `accuracy="100.0" numberOfInputValuesUsed="9" supplierCalculatedDataQuality="${poor ? 12 : 90}"`;
      return this.measurement(
        site.id,
        at,
        `<measuredValue index="1"><measuredValue><basicData xsi:type="TravelTimeData"><travelTime ${quality}><duration>${((now_ / site.bias) * r.between(0.96, 1.04)).toFixed(3)}</duration></travelTime></basicData><measuredValueExtension><measuredValueExtended><basicDataReferenceValue><referenceValueType>staticReferenceValue</referenceValueType><travelTimeData><travelTime ${quality}><duration>${free.toFixed(3)}</duration></travelTime></travelTimeData></basicDataReferenceValue></measuredValueExtended></measuredValueExtension></measuredValue></measuredValue>`,
      );
    });
    return soap("MeasuredDataPublication", values.join(""));
  }

  private measurement(id: string, at: number, values: string): string {
    return `<siteMeasurements><measurementSiteReference id="${id}" version="1" targetClass="MeasurementSiteRecord"/><measurementTimeDefault>${iso(at + this.skew)}</measurementTimeDefault>${values}</siteMeasurements>`;
  }

  private measures(now: number): string {
    const records = this.shown("ndw", now).flatMap((c) => {
      const first = this.truth.edge(c.edges[0] as string);
      const motorway = first.way.roadClass === "motorway";
      const [from] = c.windows[0] as [number, number | null];
      const [, to] = c.windows.at(-1) as [number, number | null];
      const periods =
        c.form === "nights"
          ? c.windows
              .map(
                ([a, b]) =>
                  `<com:validPeriod><com:startOfPeriod>${iso(a)}</com:startOfPeriod><com:endOfPeriod>${iso(b as number)}</com:endOfPeriod></com:validPeriod>`,
              )
              .join("")
          : "";
      const line = this.truth
        .line(c)
        .map(lonLat)
        .map(([lon, lat]) => `${lat} ${lon}`)
        .join(" ");
      const make = (id: string) =>
        `<sit:situationRecord xsi:type="sit:RoadOrCarriagewayOrLaneManagement" id="${id}" version="1"><sit:situationRecordCreationTime>${iso(c.shown[0])}</sit:situationRecordCreationTime><sit:situationRecordVersionTime>${iso(c.shown[0])}</sit:situationRecordVersionTime><sit:probabilityOfOccurrence>certain</sit:probabilityOfOccurrence><sit:source><com:sourceName><com:values><com:value lang="nl">${motorway ? "MN-O [RWS Oost-Nederland]" : "Gemeente Ootmarsveld"}</com:value></com:values></com:sourceName></sit:source><sit:validity><com:validityStatus>${c.means === "suspended" ? "suspended" : "definedByValidityTimeSpec"}</com:validityStatus><com:validityTimeSpecification><com:overallStartTime>${iso(from)}</com:overallStartTime>${to === null ? "" : `<com:overallEndTime>${iso(to)}</com:overallEndTime>`}${periods}</com:validityTimeSpecification></sit:validity><sit:cause><sit:causeType>roadMaintenance</sit:causeType></sit:cause><sit:locationReference xsi:type="loc:ItineraryByIndexedLocations"><loc:locationContainedInItinerary index="0"><loc:location xsi:type="loc:LinearLocation"><loc:gmlLineString srsName="WGS 84"><loc:posList>${line}</loc:posList></loc:gmlLineString></loc:location></loc:locationContainedInItinerary></sit:locationReference><sit:operatorActionStatus>implemented</sit:operatorActionStatus><sit:complianceOption>${c.means === "advisory" ? "advisory" : "mandatory"}</sit:complianceOption><sit:roadOrCarriagewayOrLaneManagementType>${c.means === "lanes" ? "laneClosures" : c.id.length % 2 ? "roadClosed" : "carriagewayClosures"}</sit:roadOrCarriagewayOrLaneManagementType></sit:situationRecord>`;
      const own = this.idOf(c);
      return c.twin ? [make(own), make(`${own}_B`)] : [make(own)];
    });
    return container(records.join(""));
  }
}

const iso = (t: number) => new Date(t).toISOString().replace(".000Z", "Z");
const container = (records: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><mc:messageContainer xmlns:mc="http://datex2.eu/schema/3/messageContainer"><mc:payload xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="sit:SituationPublication"><sit:situation id="x">${records}</sit:situation></mc:payload></mc:messageContainer>`;
const soap = (type: string, content: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><SOAP:Envelope xmlns:SOAP="http://schemas.xmlsoap.org/soap/envelope/"><SOAP:Body><d2LogicalModel xmlns="http://datex2.eu/schema/2/2_0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><payloadPublication xsi:type="${type}">${content}</payloadPublication></d2LogicalModel></SOAP:Body></SOAP:Envelope>`;
