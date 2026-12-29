import type { AirStation } from "@openwebmap/shared";
import { Feed } from "@openwebmap/shared/feeds";
import { readCapped } from "../proxy.ts";
import { type Bounds, inBounds, region, servedCountries } from "../region.ts";
import { bosnia, serbia } from "./balkans.ts";
import { france } from "./france.ts";
import { MAX_AGE_MS, nearestAir, PHENOMENA, POLL_MS } from "./hourly.ts";
import { cyprus, czechia, emiliaRomagna, madrid, slovenia } from "./networks.ts";
import { finland, norway, sweden } from "./nordic.ts";
import { type Add, observations } from "./observations.ts";
import { basel, upperAustria } from "./regional.ts";
import { ukAir } from "./ukair.ts";

interface Network {
  country: string;
  publisher: string;
  attribution?: (now: number) => string;
  license: string;
  homepage: string;
  bounds: Bounds;
  read: (
    get: (url: string, metadata?: boolean) => Promise<string>,
    add: Add,
    now: number,
    response: (url: string) => Promise<Response>,
  ) => Promise<void>;
}

const utc = (t: number) => new Date(t).toISOString().replace(".000Z", "Z");
const CC = "CC BY 4.0";
const bounds = (west: number, south: number, east: number, north: number) => ({
  west,
  south,
  east,
  north,
});
const chmi = "https://opendata.chmi.cz/air_quality/now/";
const madridStations =
  "https://datos.madrid.es/dataset/212629-0-estaciones-control-aire/resource/212629-0-estaciones-control-aire-csv/download/212629-0-estaciones-control-aire-csv.csv";
const arpae =
  "https://dati.arpae.it/api/explore/v2.1/catalog/datasets/aria-stazioni-di-rilevamento-qualita-dell-aria-nella-regione-emilia-romagna/exports/json";
const sepa = "https://opendata.kosava.cloud/api/v1/";

export const NETWORKS: Network[] = [
  {
    country: "AT",
    publisher: "Datenquelle: Land Oberösterreich - data.ooe.gv.at",
    license: CC,
    homepage: "https://www.data.gv.at/katalog/datasets/505a4929-6fb4-4dea-b7ea-048b5789ae29",
    bounds: bounds(12.7, 47.4, 15.1, 48.9),
    read: upperAustria,
  },
  {
    country: "CH",
    publisher: "Amt für Umwelt und Energie Basel-Stadt",
    license: CC,
    homepage: "https://data.bs.ch/explore/?q=Luftqualit%C3%A4t%20Station",
    bounds: bounds(7.5, 47.5, 7.8, 47.7),
    read: basel,
  },
  {
    country: "GB",
    publisher: "Defra UK-AIR",
    attribution: (now) =>
      `© Crown ${new Date(now).getUTCFullYear()} copyright Defra via uk-air.defra.gov.uk, licenced under the Open Government Licence (OGL)`,
    license: "OGL 3.0",
    homepage: "https://uk-air.defra.gov.uk/about-these-pages",
    bounds: bounds(-9, 49.8, 2, 61),
    read: ukAir,
  },
  {
    country: "NO",
    publisher: "Miljødirektoratet",
    license: "NLOD 2.0",
    homepage: "https://api-luftmalinger.miljodirektoratet.no/swagger/index.html",
    bounds: bounds(4, 57, 32, 72),
    read: async (get, add) =>
      norway(await get("https://api-luftmalinger.miljodirektoratet.no/public/obs/utd"), add),
  },
  {
    country: "SI",
    publisher: "ARSO – Urni podatki za kakovost zunanjega zraka",
    license: CC,
    homepage: "https://www.arso.gov.si/xml/zrak/ones_zrak_urni_podatki_zadnji.xml",
    bounds: bounds(13, 45, 17, 47),
    read: async (get, add) =>
      slovenia(
        await get("https://www.arso.gov.si/xml/zrak/ones_zrak_urni_podatki_zadnji.xml"),
        add,
      ),
  },
  {
    country: "FI",
    publisher: "FMI / mittausverkot",
    license: CC,
    homepage: "https://www.ilmatieteenlaitos.fi/liite-2",
    bounds: bounds(19, 59, 32, 71),
    read: async (get, add, now) => {
      const end = Math.floor(now / POLL_MS) * POLL_MS;
      const times = `&starttime=${utc(end - MAX_AGE_MS)}&endtime=${utc(end)}`;
      for (const network of ["urban", "fmi"])
        finland(
          await get(
            "https://opendata.fmi.fi/wfs?service=WFS&version=2.0.0&request=GetFeature&storedquery_id=" +
              network +
              "::observations::airquality::hourly::multipointcoverage" +
              times,
          ),
          add,
        );
    },
  },
  {
    country: "CY",
    publisher: "Department of Labour Inspection (Cyprus)",
    license: "CC BY-SA 4.0",
    homepage:
      "https://www.data.gov.cy/index.php/el/dataset/trehoyses-metriseis-atmosfairikon-rypon-api",
    bounds: bounds(32, 34.3, 35, 35.9),
    read: async (get, add) =>
      cyprus(await get("https://www.airquality.dli.mlsi.gov.cy/all_stations_data_PM"), add),
  },
  {
    country: "CZ",
    publisher: "ČHMÚ",
    license: CC,
    homepage: "https://opendata.chmi.cz/air_quality/",
    bounds: bounds(12, 48, 19, 52),
    read: async (get, add) =>
      czechia(
        await get(`${chmi}metadata/metadata.json`, true),
        await get(`${chmi}data/airquality_1h_avg_CZ.csv`),
        add,
      ),
  },
  {
    country: "ES",
    publisher: "Ayuntamiento de Madrid",
    license: CC,
    homepage: "https://datos.madrid.es/dataset/212531-0-calidad-aire-tiempo-real/information",
    bounds: bounds(-4, 40, -3, 41),
    read: async (get, add) =>
      madrid(
        await get(madridStations, true),
        await get(
          "https://ciudadesabiertas.madrid.es/dynamicAPI/API/query/calair_tiemporeal.csv?pageSize=5000",
        ),
        add,
      ),
  },
  {
    country: "IT",
    publisher: "Arpae Emilia-Romagna",
    license: CC,
    homepage: "https://apps.arpae.it/data-hub/aria-hub",
    bounds: bounds(9, 43, 13, 46),
    read: async (get, add) =>
      emiliaRomagna(
        await get(arpae, true),
        await get(
          "https://apps.arpae.it/REST/qa_archivio_dati_public?sort=-reftime&max_results=500",
        ),
        add,
      ),
  },
  {
    country: "SE",
    publisher: "Naturvårdsverket / SMHI",
    license: "CC0 1.0",
    homepage: "https://datavardluft.smhi.se/52North/api/",
    bounds: bounds(10, 55, 25, 70),
    read: async (get, add) => {
      for (const p of Object.keys(PHENOMENA))
        sweden(
          await get(
            "https://datavardluft.smhi.se/52North/api/timeseries?phenomenon=" +
              p +
              "&expanded=true",
          ),
          p,
          add,
        );
    },
  },
  {
    country: "FR",
    publisher: "LCSQA / Geod’air",
    license: "Licence Ouverte 2.0",
    homepage: "https://www.geodair.fr/",
    bounds: bounds(-6, 41, 10, 52),
    read: async (_get, add, now, response) => {
      // Today's file can be missing or empty for the first hours of the day.
      const today = utc(now).slice(0, 10);
      // The hour ending at midnight belongs to the previous file.
      const earliest = utc(now - MAX_AGE_MS - 1).slice(0, 10);
      for (const date of new Set([earliest, today])) {
        const url = `https://files.data.gouv.fr/ineris/lcsqa/concentrations-de-polluants-atmospheriques-reglementes/temps-reel/${date.slice(0, 4)}/FR_E2_${date}.csv`;
        try {
          await france(await response(url), add);
        } catch (error) {
          if (earliest === today || !(error instanceof Error && error.cause === 404)) throw error;
        }
      }
    },
  },
  {
    country: "RS",
    publisher: "SEPA / Košava",
    license: "SODL",
    homepage: "https://opendata.kosava.cloud/api-docs",
    bounds: bounds(18.8, 42, 23.1, 46.3),
    read: async (get, add, now) => {
      const end = Math.floor(now / POLL_MS) * POLL_MS;
      const window = `?from=${utc(end - 3 * POLL_MS)}&to=${utc(end + 2 * POLL_MS)}`;
      serbia(
        await get(`${sepa}stations`, true),
        await get(`${sepa}observations${window}`),
        now,
        add,
      );
    },
  },
  {
    country: "BA",
    publisher: "Federalni hidrometeorološki zavod (FHMZ)",
    license: "zrak.fhmzbih.gov.ba",
    homepage: "https://zrak.fhmzbih.gov.ba/export_service.htm",
    bounds: bounds(15.7, 42.5, 19.7, 45.4),
    read: (get, add, now) => bosnia(get, now, add),
  },
];

const prefix = (n: Network) => `air-${n.country.toLowerCase()}`;
const enabled = (country: string) => servedCountries().includes(country.toLowerCase());

/** One poll per network, never from a map or place request. An outage only ages its own data. */
export class NationalAir {
  private readonly eea: { recent: () => AirStation[] };
  private readonly now: () => number;
  private readonly fetch: typeof fetch;
  private readonly userAgent: string;
  private readonly metadata = new Map<string, { text: string; at: number }>();
  private readonly snapshots = new Map<string, AirStation[]>();
  private readonly active = new Set<string>();
  private readonly timers: ReturnType<typeof setTimeout>[] = [];
  private readonly sources = NETWORKS.map((network) => ({
    network,
    feed: new Feed({
      id: prefix(network),
      name: `${network.publisher} – air quality`,
      country: network.country,
      publisher: network.publisher,
      get attribution() {
        return network.attribution?.(Date.now()) ?? network.publisher;
      },
      license: network.license,
      homepage: network.homepage,
      provides: ["air-quality"],
      pollIntervalS: 3600,
      maxAgeS: 4 * 3600,
    }),
  }));

  constructor(
    eea: { recent: () => AirStation[] },
    userAgent: string,
    request = fetch,
    now = Date.now,
  ) {
    this.eea = eea;
    this.fetch = request;
    this.userAgent = userAgent;
    this.now = now;
  }

  feeds() {
    return this.sources.filter((s) => enabled(s.network.country)).map((s) => s.feed);
  }

  async refresh(country: string) {
    const source = this.sources.find((s) => s.network.country === country);
    if (!source || !enabled(country) || this.active.has(country)) return;
    this.active.add(country);
    const { network, feed } = source;
    try {
      await feed.watch(async () => {
        const now = this.now();
        const deadline = AbortSignal.timeout(10 * 60_000);
        const pending = new Map<string, string>();
        const response = async (url: string) => {
          const res = await this.fetch(url, {
            headers: { "user-agent": this.userAgent },
            signal: AbortSignal.any([
              deadline,
              AbortSignal.timeout(country === "SE" ? 100_000 : 30_000),
            ]),
          });
          if (res.status !== 200) {
            await res.body?.cancel();
            throw new Error(`${network.publisher} HTTP ${res.status}`, { cause: res.status });
          }
          return res;
        };
        const get = async (url: string, metadata = false) => {
          const cached = this.metadata.get(url);
          if (cached && now - cached.at < 24 * POLL_MS) return cached.text;
          const bytes = await readCapped(
            await response(url),
            metadata || country === "RS" ? 3 * 1024 * 1024 : 1024 * 1024,
          );
          if (!bytes) throw new Error(`${network.publisher} response too large`);
          const text = bytes.toString("utf8");
          if (metadata) pending.set(url, text);
          return text;
        };
        const stations = await observations(
          prefix(network),
          network.attribution?.(now) ?? network.publisher,
          network.license,
          network.bounds,
          now,
          (add) => network.read(get, add, now, response),
        );
        if (!stations.length) throw new Error("no current observations");
        for (const [url, text] of pending) this.metadata.set(url, { text, at: now });
        for (const [url, entry] of this.metadata)
          if (now - entry.at >= 24 * POLL_MS) this.metadata.delete(url);
        this.snapshots.set(country, stations);
        feed.ok(stations.length, {
          at: now,
          dataAt: Math.max(...stations.map((s) => Date.parse(s.measuredAt))),
        });
      });
    } finally {
      this.active.delete(country);
    }
  }

  start(log: (message: string) => void) {
    for (const {
      network: { country },
    } of this.sources) {
      const run = () =>
        void this.refresh(country).catch((err) =>
          log(`air quality (${country}) failed: ${String(err)}`),
        );
      const start = () => {
        run();
        this.timers.push(setInterval(run, POLL_MS).unref());
      };
      // ARSO explicitly recommends minute 45.
      if (country === "SI")
        this.timers.push(
          setTimeout(start, (POLL_MS + 45 * 60_000 - (this.now() % POLL_MS)) % POLL_MS).unref(),
        );
      else start();
    }
  }

  stop() {
    for (const timer of this.timers) clearTimeout(timer);
  }

  recent() {
    const now = this.now(),
      bounds = region();
    const stations = new Map<string, AirStation>();
    const primary = new Set<string>();
    for (const [country, list] of this.snapshots) {
      if (!enabled(country)) continue;
      for (const s of list) {
        const age = now - Date.parse(s.measuredAt);
        if (age < 0 || age > MAX_AGE_MS || !inBounds(bounds, s.lat, s.lon)) continue;
        // These networks have their own identifiers and more precise
        // coordinates. Use EEA as a whole-country fallback, never guess a station match.
        if (country === "SI" || country === "FI" || country === "CY") primary.add(country);
        stations.set(`${country}:${s.id.slice(s.id.indexOf(":") + 1)}`, s);
      }
    }
    for (const s of this.eea.recent()) {
      const id = s.id.slice(4);
      if (primary.has(id.slice(0, 2))) continue;
      const key = `${id.slice(0, 2)}:${id}`;
      const existing = stations.get(key);
      if (
        !existing ||
        existing.measuredAt < s.measuredAt ||
        (existing.measuredAt === s.measuredAt && existing.components.length < s.components.length)
      )
        stations.set(key, s);
    }
    return [...stations.values()];
  }

  at(lon: number, lat: number) {
    return nearestAir(this.recent(), lon, lat);
  }
}
