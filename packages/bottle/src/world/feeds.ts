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
  /** The part measured; a detector's is its place, twice. */
  cut: [number, number];
  /** Every sensor lies a little, always the same way: 1.05 = 5 % too fast. */
  bias: number;
  /** A detector's values, in their order. */
  values?: readonly Measured[];
  /** Not measuring any more: the last value stays with its old time (or none comes). */
  dead?: "stuck" | "nodata";
}

const xml = (text: string): WireResponse => ({
  status: 200,
  headers: { "content-type": "application/x-gzip" },
  body: new Uint8Array(gzipSync(text)),
});
const MIN = 60_000;
/** NDW's motorways have a detector every 500 m or so, with gaps. */
const LOOP_EVERY_M = 700;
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
        const count = Math.ceil(edge.lengthM / LOOP_EVERY_M);
        for (let i = 0; i < count; i++) {
          const broken = dead.chance(0.08) && { dead: dead.pick(["stuck", "nodata"] as const) };
          const at = (i + place.between(0.2, 0.8)) / count;
          this.loops.push({
            id: `RWS01_MONIBAS_${edge.way.id}_${edge.key.replace("/", "_")}_${i}`,
            edges: [edge],
            cut: [at, at],
            bias: lie.between(0.97, 1.06),
            values: this.loops.length % 6 ? TOGETHER : BY_LENGTH,
            ...broken,
          });
        }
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
    for (const { edges, dead } of [...this.loops, ...this.routes]) {
      if (dead) continue;
      const time = (speed: (e: Edge) => number) =>
        edges.reduce((sum, e) => sum + e.lengthM / speed(e), 0);
      const ratio = time((e) => e.speedKph) / time((e) => this.truth.speed(e.key, at));
      for (const e of edges) out.set(e.key, Math.min(ratio, out.get(e.key) ?? 1));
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
    if (pathname.includes("afsluitingen")) return xml(situations(""));
    if (pathname.includes("meetgegevens")) return xml(measured(""));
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
        (line[0]?.[0] ?? 0) < (line.at(-1)?.[0] ?? 0) ? " Hengelo -> Emsaue" : " Emsaue -> Hengelo",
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
      case "/snelheden_en_intensiteiten_configuratie_meetlocaties.xml.gz":
        return xml(this.loopTable());
      case "/snelheden_en_intensiteiten_meetgegevens.xml.gz":
        return xml(this.speeds(now));
      case "/reistijden_configuratie_meetlocaties.xml.gz":
        return xml(this.routeTable());
      case "/reistijden_meetgegevens.xml.gz":
        return xml(this.travelTimes(now));
      case "/tijdelijke_verkeersmaatregelen_afsluitingen.xml.gz":
        return xml(this.measures(now));
      default:
        return { status: 403, headers: {}, body: new Uint8Array() };
    }
  }

  /** Where the detectors are, and which of a site's values is what. */
  private loopTable(): string {
    const sites = this.loops.map(({ id, edges, cut, values: measures = TOGETHER }) => {
      const edge = edges[0] as Edge;
      const [lon, lat] = lonLat(along(edges, cut)[0] as Spot);
      const [a, b] = along(edges, [Math.max(0, cut[0] - 0.01), Math.min(1, cut[1] + 0.01)]) as [
        Spot,
        Spot,
      ];
      const bearing = Math.round(
        ((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI + 360) % 360,
      );
      const values = LANES.flatMap((lane) =>
        measures.map(({ type, vehicles }, i) => {
          const index = (lane - 1) * measures.length + i + 1;
          return `<roa:measurementSpecificCharacteristics index="${index}"><roa:measurementSpecificCharacteristics><roa:period>60.0</roa:period><roa:specificMeasurementValueType>${type}</roa:specificMeasurementValueType><roa:specificVehicleCharacteristics>${vehicles}</roa:specificVehicleCharacteristics><roa:specificLane><loc:laneNumber>${lane}</loc:laneNumber></roa:specificLane></roa:measurementSpecificCharacteristics></roa:measurementSpecificCharacteristics>`;
        }),
      );
      const slip = edge.way.use === "ramp" ? "exitSlipRoad" : "mainCarriageway";
      return `<roa:measurementSite id="${id}" version="1"><roa:measurementSiteNumberOfLanes>${LANES.length}</roa:measurementSiteNumberOfLanes>${values.join("")}<roa:measurementSiteLocation xsi:type="loc:PointLocation"><loc:supplementaryPositionalDescription><loc:carriageway><loc:carriageway>${slip}</loc:carriageway></loc:carriageway></loc:supplementaryPositionalDescription><loc:pointByCoordinates><loc:bearing>${bearing}</loc:bearing><loc:pointCoordinates><loc:latitude>${lat}</loc:latitude><loc:longitude>${lon}</loc:longitude></loc:pointCoordinates></loc:pointByCoordinates></roa:measurementSiteLocation></roa:measurementSite>`;
    });
    return siteTable("NDW01_AVG_TRAFFICFLOWTRAFFICSPEED", sites);
  }

  private routeTable(): string {
    const sites = this.routes.map(({ id, edges, cut }) => {
      const parts = edges.map((edge, i) => {
        const line = along([edge], [i === 0 ? cut[0] : 0, i === edges.length - 1 ? cut[1] : 1])
          .map(lonLat)
          .map(([lon, lat]) => `${lat} ${lon}`);
        return `<loc:locationContainedInItinerary index="${i}"><loc:location xsi:type="loc:LinearLocation"><loc:supplementaryPositionalDescription><loc:lengthAffected>${edge.lengthM.toFixed(3)}</loc:lengthAffected><loc:carriageway><loc:carriageway>mainCarriageway</loc:carriageway></loc:carriageway></loc:supplementaryPositionalDescription><loc:gmlLineString><loc:posList>${line.join(" ")}</loc:posList></loc:gmlLineString></loc:location></loc:locationContainedInItinerary>`;
      });
      return `<roa:measurementSite id="${id}" version="1"><roa:measurementSiteName><com:values><com:value lang="nl">Route ’s-Graven &amp; zo</com:value></com:values></roa:measurementSiteName><roa:measurementSiteLocation xsi:type="loc:ItineraryByIndexedLocations">${parts.join("")}</roa:measurementSiteLocation></roa:measurementSite>`;
    });
    return siteTable("NDW01_AVG_TRAVELTIME", sites);
  }

  /** When a value published now was measured. */
  private measuredAt(site: Site, now: number): number {
    if (site.dead === "stuck") return this.truth.plan.start - 400 * 24 * 60 * MIN;
    return Math.floor(now / MIN) * MIN - 2 * MIN;
  }

  private speeds(now: number): string {
    /** By edge: how many of its detectors have a value. */
    const heard = new Map<Edge, number>();
    const values = this.loops.map((site) => {
      const at = this.measuredAt(site, now);
      const edge = site.edges[0] as Edge;
      let silent = 0;
      const lanes = LANES.map((lane) => {
        const r = this.noise.fork(`${site.id}|${lane}|${at}`);
        // nobody passed, or the loop is broken
        const nothing = site.dead === "nodata" || r.chance(0.04);
        if (nothing) silent++;
        const speed =
          site.dead === "stuck"
            ? 9
            : this.truth.speed(edge.key, at) * site.bias * r.between(0.95, 1.05);
        const lorries = r.chance(0.5) ? 60 : 0;
        // one lorry alone is measured badly
        const lorry = lorries ? r.pick([speed, 243]) : -1;
        const { values: measures = TOGETHER } = site;
        return measures
          .map(({ type, vehicles }, i) => {
            const flow = vehicles === ANY ? 720 : vehicles === LONG ? lorries : 720 - lorries;
            const kph = vehicles === ANY ? speed : lorry;
            const data =
              type === "trafficFlow"
                ? `<roa:basicData xsi:type="roa:TrafficFlow"><roa:vehicleFlow accuracy="0.0"><com:vehicleFlowRate>${nothing ? 0 : flow}</com:vehicleFlowRate></roa:vehicleFlow></roa:basicData>`
                : `<roa:basicData xsi:type="roa:TrafficSpeed"><roa:averageVehicleSpeed accuracy="0.0"><com:speed>${nothing ? "-1.0" : kph.toFixed(1)}</com:speed></roa:averageVehicleSpeed></roa:basicData>`;
            return quantity((lane - 1) * measures.length + i + 1, data);
          })
          .join("");
      });
      heard.set(edge, (heard.get(edge) ?? 0) + (site.dead || silent === LANES.length ? 0 : 1));
      return this.measurement(site.id, at, lanes.join(""));
    });
    // our service wants one for every 3 km of a road
    for (const [edge, count] of heard)
      if (count * 3000 < edge.lengthM) this.gaps.set(edge.key, now);
    return measured(values.join(""));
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
        quantity(
          1,
          `<roa:basicData xsi:type="roa:TravelTimeData"><roa:travelTimeType>reconstituted</roa:travelTimeType><roa:travelTime ${quality}><roa:duration>${((now_ / site.bias) * r.between(0.96, 1.04)).toFixed(3)}</roa:duration></roa:travelTime><roa:normallyExpectedTravelTime ${quality}><roa:duration>${free.toFixed(3)}</roa:duration></roa:normallyExpectedTravelTime></roa:basicData>`,
        ),
      );
    });
    return measured(values.join(""));
  }

  private measurement(id: string, at: number, values: string): string {
    return `<roa:siteMeasurements><roa:measurementSiteReference targetClass="roa:MeasurementSite" id="${id}" version="1"/>${values}<roa:measurementTimeDefault><roa:timeValue>${iso(at + this.skew)}</roa:timeValue></roa:measurementTimeDefault></roa:siteMeasurements>`;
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
    return situations(records.join(""));
  }
}

const iso = (t: number) => new Date(t).toISOString().replace(".000Z", "Z");
const container = (type: string, content: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><mc:messageContainer xmlns:mc="http://datex2.eu/schema/3/messageContainer"><mc:payload xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="${type}">${content}</mc:payload></mc:messageContainer>`;
const situations = (records: string) =>
  container("sit:SituationPublication", `<sit:situation id="x">${records}</sit:situation>`);
const measured = (values: string) => container("roa:MeasuredDataPublication", values);
const siteTable = (id: string, sites: string[]) =>
  container(
    "roa:MeasurementSiteTablePublication",
    `<roa:measurementSiteTable id="${id}" version="latest">${sites.join("")}</roa:measurementSiteTable>`,
  );
const quantity = (index: number, data: string) =>
  `<roa:physicalQuantity index="${index}"><roa:physicalQuantity xsi:type="roa:SinglePhysicalQuantity">${data}</roa:physicalQuantity></roa:physicalQuantity>`;

const LANES = [1, 2];
const byLength = (operator: string) =>
  `<com:lengthCharacteristic><com:comparisonOperator>${operator}</com:comparisonOperator><com:vehicleLength>5.6</com:vehicleLength></com:lengthCharacteristic>`;
const ANY = "<com:vehicleType>anyVehicle</com:vehicleType>";
const SHORT = byLength("lessThan");
const LONG = byLength("greaterThanOrEqualTo");
interface Measured {
  type: "trafficFlow" | "trafficSpeed";
  vehicles: string;
}
/** What a detector measures in each lane. */
const TOGETHER: readonly Measured[] = [
  { type: "trafficFlow", vehicles: ANY },
  { type: "trafficSpeed", vehicles: ANY },
];
/** Some tell the same vehicles apart by their length, too. */
const BY_LENGTH: readonly Measured[] = [
  { type: "trafficFlow", vehicles: SHORT },
  { type: "trafficFlow", vehicles: LONG },
  { type: "trafficFlow", vehicles: ANY },
  { type: "trafficSpeed", vehicles: LONG },
  { type: "trafficSpeed", vehicles: ANY },
];
