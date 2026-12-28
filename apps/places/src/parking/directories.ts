import { instant, type ParkingFeed, type Reading } from "./readings.ts";

/** One directory per store. A failed refresh never extends the old directory's lifetime. */
function daily<T>() {
  let cached: { at: number; value: T } | undefined;
  return async (load: () => Promise<T>) => {
    const at = Date.now();
    if (!cached || at - cached.at >= 24 * 3600_000) cached = { at, value: await load() };
    return cached.value;
  };
}

interface Facility {
  id: number;
  name: { fi: string };
  type: string;
  status: string;
  usages: string[];
  location: { bbox: [number, number, number, number]; type: string };
  ports: {
    entry: boolean;
    pedestrian: boolean;
    bicycle: boolean;
    location: { coordinates: [number, number] };
  }[];
}

interface Utilization {
  facilityId: number;
  capacityType: string;
  usage: string;
  timestamp: string;
  spacesAvailable: number;
  capacity: number;
  openNow: boolean;
}

const LIIPI = "https://parking.fintraffic.fi/api/v1/";

export function fintraffic(): ParkingFeed {
  const directory = daily<Map<number, Facility>>();
  return {
    id: "fintraffic",
    country: "FI",
    publisher: "Fintraffic / LIIPI",
    license: "CC BY 4.0",
    homepage: "https://parking.fintraffic.fi/docs/index.html",
    bounds: [19, 59.7, 32, 70.2],
    async load(read) {
      const byId = await directory(async () => {
        const data = await read.json<{ results: Facility[]; hasMore: boolean }>(
          `${LIIPI}facilities?statuses=IN_OPERATION`,
        );
        if (data.hasMore || !data.results.length) throw new Error("Incomplete LIIPI directory");
        return new Map(
          data.results
            .filter((f) => f?.status === "IN_OPERATION" && f.type === "CAR")
            .map((f) => [f.id, f]),
        );
      });
      const rows = await read.json<Utilization[]>(`${LIIPI}utilizations`);
      const out: Reading[] = [];
      for (const r of rows) {
        const f = byId.get(r?.facilityId);
        if (!f || r.capacityType !== "CAR" || r.openNow !== true || !f.usages?.includes(r.usage))
          continue;
        // A garage can have overlapping tariffs. Prefer its general-public count and never
        // add a commuter quota to it or substitute it when the public counter is down.
        const parkRide = !f.usages.includes("COMMERCIAL");
        if (r.usage !== (parkRide ? "PARK_AND_RIDE" : "COMMERCIAL")) continue;
        const entry = f.ports?.find((p) => p.entry && !p.pedestrian && !p.bicycle);
        const box = f.location?.bbox;
        if (!box?.every(Number.isFinite) || f.location.type !== "Polygon" || !f.name?.fi) continue;
        const [w, s, e, n] = box;
        if (!(e >= w && n >= s && e - w < 0.02 && n - s < 0.01)) continue;
        const [lon, lat] = entry?.location?.coordinates ?? [(w + e) / 2, (s + n) / 2];
        if (lon < w - 0.002 || lon > e + 0.002 || lat < s - 0.001 || lat > n + 0.001) continue;
        out.push({
          id: `${f.id}.${parkRide ? "pr" : "public"}`,
          name: parkRide ? `P+R ${f.name.fi}` : f.name.fi,
          credit: parkRide ? "Fintraffic / LIIPI P+R" : undefined,
          lon,
          lat,
          free: r.spacesAvailable,
          capacity: r.capacity,
          at: instant(r.timestamp),
        });
      }
      return out;
    },
  };
}

const SPDP = "https://opendata.technolution.nl/opendata/parkingdata/v1";
interface Index {
  parkingFacilities: {
    identifier: string;
    name: string;
    limitedAccess: boolean;
    dynamicDataUrl: string;
    locationForDisplay?: { coordinatesType: string; latitude: number; longitude: number };
  }[];
}
interface Dynamic {
  parkingFacilityDynamicInformation: {
    identifier: string;
    facilityActualStatus: {
      open: boolean;
      full: boolean;
      parkingCapacity: number;
      vacantSpaces: number;
      lastUpdated: number;
    };
  };
}

export function utrecht(): ParkingFeed {
  const directory = daily<Index["parkingFacilities"]>();
  // The city's directory also lists facilities elsewhere. Its licence covers Utrecht only.
  const bounds: ParkingFeed["bounds"] = [5.08, 52.075, 5.14, 52.11];
  const [w, s, e, n] = bounds;
  return {
    id: "utrecht",
    country: "NL",
    publisher: "Gemeente Utrecht / P-route",
    license: "CC0 1.0",
    homepage:
      "https://open.utrecht.nl/dataset/p-route-parkeren/3b37d18c-f1f0-44a4-b015-eb5ba552f5ff",
    bounds,
    async load(read) {
      const sites = await directory(async () => {
        const city = await read.json<Index>(
          "https://data.utrecht.nl/sites/default/files/open-data/p-route-autoparkeren.json",
        );
        const ids = new Set(
          city.parkingFacilities
            .filter((p) => p?.limitedAccess === false && p.dynamicDataUrl)
            .map((p) => p.identifier),
        );
        const current = await read.json<Index>(SPDP);
        const selected = current.parkingFacilities.filter((f) => {
          const p = f?.locationForDisplay;
          return (
            p?.coordinatesType === "WGS84" &&
            p.longitude >= w &&
            p.longitude <= e &&
            p.latitude >= s &&
            p.latitude <= n &&
            ids.has(f.identifier) &&
            /^[a-f0-9-]{36}$/.test(f.identifier) &&
            f.limitedAccess === false &&
            f.dynamicDataUrl === `${SPDP}/dynamic/${f.identifier}`
          );
        });
        if (!selected.length || selected.length > 20)
          throw new Error("Unexpected P-route directory size");
        return selected;
      });
      const out: Reading[] = [];
      for (const f of sites) {
        const p = f.locationForDisplay;
        const data = await read
          .json<Dynamic>(`${SPDP}/dynamic/${f.identifier}`)
          .catch(() => undefined);
        const info = data?.parkingFacilityDynamicInformation;
        const r = info?.facilityActualStatus;
        if (
          !p ||
          info?.identifier !== f.identifier ||
          r?.open !== true ||
          r.full !== (r.vacantSpaces === 0) ||
          !Number.isSafeInteger(r.lastUpdated)
        )
          continue;
        out.push({
          id: f.identifier,
          name: f.name.replace(/^(.+) - \1$/, "$1"),
          lon: p.longitude,
          lat: p.latitude,
          free: r.vacantSpaces,
          capacity: r.parkingCapacity,
          at: r.lastUpdated * 1000,
        });
      }
      return out;
    },
  };
}

interface UlmGarage {
  id: number;
  name: string;
  last_update: string;
  total_parking_spaces: number;
  vacant_parking_spaces: number;
}

interface ParkingResult {
  geometry: { coordinates: [number, number] };
  properties: { city: string; name?: string; extra?: { access?: string } };
}

const garageName = (name: string) =>
  name
    .toLowerCase()
    .replace(/^parkhaus | ?(?:parkhaus|garage)$/g, "")
    .trim();

/** The operator gives no positions. Resolve unique public car parks by name in our own index. */
export function ulm(geocoderUrl: string): ParkingFeed {
  const directory = daily<Map<string, ParkingResult>>();
  const bounds: ParkingFeed["bounds"] = [9.95, 48.38, 10.03, 48.43];
  return {
    id: "ulm",
    country: "DE",
    publisher: "Ulmer Parkbetriebs-GmbH",
    license: "dl-de/by-2-0",
    homepage: "https://parken-in-ulm.de/parkdaten/",
    bounds,
    maxAgeMinutes: 10,
    async load(read) {
      const data = await read.json<{ result: { facilities: UlmGarage[] } }>(
        "https://parken-in-ulm.de/get_parking_data",
        {},
      );
      const rows = data.result.facilities;
      // Bound the daily searches even if the operator changes the feed's scope.
      if (!rows.length || rows.length > 30) throw new Error("Unexpected Ulm garage list");
      const byName = await directory(async () => {
        const points = new Map<string, ParkingResult>();
        for (const { name } of rows) {
          if (typeof name !== "string" || !name.trim() || name.length > 120) continue;
          const query = new URLSearchParams({
            q: name,
            osm_tag: "amenity:parking",
            bbox: bounds.join(","),
            limit: "10",
          });
          const { features } = await read.json<{ features: ParkingResult[] }>(
            `${geocoderUrl}/api?${query}`,
          );
          const matches = features.filter(
            ({ properties: p }) =>
              p.city === "Ulm" &&
              p.extra?.access === "yes" &&
              p.name &&
              garageName(p.name) === garageName(name),
          );
          if (matches.length === 1 && matches[0]) points.set(name, matches[0]);
        }
        if (!points.size) throw new Error("No matching Ulm garages");
        return points;
      });
      const out: Reading[] = [];
      for (const r of rows) {
        const point = byName.get(r.name);
        // Zero also means closed for renovation or outside public hours.
        if (
          !point?.properties.name ||
          r.vacant_parking_spaces <= 0 ||
          typeof r.last_update !== "string"
        )
          continue;
        out.push({
          id: r.id,
          // Keep the full OSM name so both clients match suffixes like "Westgarage".
          name: point.properties.name,
          lon: point.geometry.coordinates[0],
          lat: point.geometry.coordinates[1],
          capacity: r.total_parking_spaces,
          free: r.vacant_parking_spaces,
          at: instant(`${r.last_update.replace(" ", "T")}Z`),
        });
      }
      return out;
    },
  };
}
