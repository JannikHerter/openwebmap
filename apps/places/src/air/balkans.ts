import { setTimeout as delay } from "node:timers/promises";
import { POLL_MS } from "./hourly.ts";
import { type Add, localHour } from "./observations.ts";

interface SerbianStation {
  station_id: string;
  station_name: string;
  station_code: string;
  station_type: string | null;
  end_date: string | null;
  latitude: number;
  longitude: number;
  active: boolean;
}
interface SerbianRow {
  station_id: string;
  parameter_code: string;
  time_start_utc: string;
  time_end_utc: string;
  value: number;
  unit: string;
  data_status: string;
  aggregation_type: string;
}

/** Košava labels Belgrade local time as Z, even for the publication time. Check that clock
 * on each poll so a fix at the publisher can't silently shift observations back an hour. */
export function serbia(metadata: string, json: string, now: number, add: Add) {
  const stations = new Map(
    (JSON.parse(metadata) as SerbianStation[])
      // The register can leave station_type empty even for a mobile laboratory.
      .filter(
        (s) =>
          s.active === true &&
          !s.end_date &&
          /^RS[0-9]{4}[A-Z]$/.test(s.station_code) &&
          !/(?:^|\s)(?:mobil(?:e|n[ai])|мобилн[аи])(?:\s|$)/iu.test(
            `${s.station_type ?? ""} ${s.station_name}`,
          ),
      )
      .map((s) => [s.station_id, s]),
  );
  const { meta, data } = JSON.parse(json) as {
    meta: { generated_at_utc: string; count: number };
    data: SerbianRow[];
  };
  const generated = Date.parse(meta.generated_at_utc);
  const local = localHour("Europe/Belgrade");
  const hour = (s: string) =>
    /^\d{4}-\d\d-\d\dT\d\d:00:00Z$/.test(s) ? local(`${s.slice(0, 13).replace("T", " ")}:00`) : NaN;
  const published = hour(`${meta.generated_at_utc.slice(0, 13)}:00:00Z`) + (generated % POLL_MS);
  if (
    data.length !== meta.count ||
    !(generated > now && published <= now && now - published < POLL_MS)
  )
    throw new Error("unconfirmed Košava clock or incomplete snapshot");
  for (const r of data) {
    const s = stations.get(r.station_id);
    const end = hour(r.time_end_utc);
    if (
      !s ||
      r.unit !== "ug.m-3" ||
      r.data_status !== "preliminary" ||
      r.aggregation_type !== "hourly_mean" ||
      end - hour(r.time_start_utc) !== POLL_MS ||
      end > published
    )
      continue;
    add(
      { id: s.station_code, name: s.station_name, lon: s.longitude, lat: s.latitude },
      end,
      r.parameter_code,
      r.value,
    );
  }
}

interface BosnianStation {
  id: number;
  stationId: string;
  name: string;
  mobile: boolean;
  latitude: number;
  longitude: number;
  beginPosition: string;
  endPosition?: string;
  pollutants: { id: number }[];
}

const FHMZ = "https://zrak.fhmzbih.gov.ba/rest";
const codes: Record<number, string> = { 287: "PM10", 379: "PM2.5", 657: "NO2", 499: "O3" };

/** FHMZ permits one request per half second. Space even metadata calls a second apart. */
export async function bosnia(
  get: (url: string, metadata?: boolean) => Promise<string>,
  now: number,
  add: Add,
  pace: () => Promise<void> = () => delay(1000),
) {
  const hour = localHour("Europe/Sarajevo");
  const day = (ms: number) =>
    `${new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Sarajevo" })
      .format(ms)
      .replaceAll("/", ".")}.`;
  const forms = JSON.parse(await get(`${FHMZ}/forms/type1`, true)) as { data: number[][] };
  const series = new Map<number, Set<number>>();
  for (const [id, p, type] of forms.data) {
    if (!id || !Number.isSafeInteger(id) || !p || !codes[p] || type !== 0) continue;
    const set = series.get(id) ?? new Set<number>();
    set.add(p);
    series.set(id, set);
  }
  if (series.size > 60) throw new Error("unexpected FHMZ network size");
  const dates = `&begin_date=${day(now - 4 * POLL_MS)}&end_date=${day(now)}`;
  // An individual broken station or series must not discard the entire network.
  // Stop on a publisher refusal or a sustained outage.
  let failedStations = 0;
  function unavailable() {
    if (++failedStations >= 3) throw new Error("three FHMZ stations unavailable");
  }
  async function part<T>(url: string, metadata = false): Promise<T | undefined> {
    await pace();
    try {
      return JSON.parse(await get(url, metadata)) as T;
    } catch (error) {
      if (
        error instanceof Error &&
        (error.cause === 429 || error.cause === 403 || error.cause === 503)
      )
        throw error;
      return undefined;
    }
  }
  for (const [id, pollutants] of series) {
    const s = await part<BosnianStation>(`${FHMZ}/station/detail/${id}`, true);
    if (!s) {
      unavailable();
      continue;
    }
    if (
      s.id !== id ||
      !Array.isArray(s.pollutants) ||
      !/^STA-BA\d{4}[A-Z]$/.test(s.stationId) ||
      s.mobile !== false ||
      s.endPosition
    )
      continue;
    const site = { id: s.stationId.slice(4), name: s.name, lon: s.longitude, lat: s.latitude };
    let missing = false;
    let received = false;
    for (const p of pollutants) {
      if (!s.pollutants.some((x) => x.id === p)) continue;
      const values = await part<{ time: string; validity: string; value: number }[]>(
        `${FHMZ}/export/json?station=${id}&pollutant=${p}&aqdata_type=0${dates}`,
      );
      if (!Array.isArray(values)) {
        missing = true;
        continue;
      }
      received = true;
      for (const row of values) {
        if (row.validity !== "Valid" || !/^\d{4}-\d\d-\d\dT\d\d:00:00$/.test(row.time)) continue;
        const end = hour(row.time.slice(0, 16).replace("T", " "));
        if (end - POLL_MS >= Date.parse(s.beginPosition))
          add(site, end, codes[p] as string, row.value);
      }
    }
    if (received) failedStations = 0;
    else if (missing) unavailable();
  }
}
