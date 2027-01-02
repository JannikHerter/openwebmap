import { cifsLine } from "./cifs.ts";
import {
  type Bulletin,
  DAY,
  fields,
  inside,
  instant,
  json,
  midnight,
  type Notice,
  noticeId,
  noticeSource,
  string,
} from "./notices.ts";
import { textLines } from "./sites.ts";
import type { SourceContext } from "./types.ts";

// Explore's JSON export is the whole table, including rows past the records API's
// first page. data_processed dates the data, not the HTTP response.
async function table(
  url: string,
  ctx: SourceContext,
  parse: (p: Record<string, unknown>) => Notice | undefined,
): Promise<Bulletin> {
  const meta = fields(fields(fields(await json(url, ctx)).metas).default);
  const dataAt = instant(meta.data_processed);
  const rows = await json(`${url}/exports/json`, ctx);
  if (!Array.isArray(rows) || rows.length !== meta.records_count)
    throw new Error("incomplete export");
  return { dataAt, notices: rows.flatMap((row) => parse(fields(row)) ?? []) };
}

export function paris(p: Record<string, unknown>): Notice | undefined {
  const id = string(p.id);
  const line = cifsLine(string(p.polyline));
  if (
    !/^[\w-]{1,120}$/.test(id) ||
    line.length < 2 ||
    !line.every((pt) => inside(pt, [2.2, 48.8, 2.5, 48.93])) ||
    p.schedule ||
    !["ONE_DIRECTION", "BOTH_DIRECTIONS"].includes(string(p.direction)) ||
    (p.type !== "CONSTRUCTION" && p.type !== "ROAD_CLOSED")
  )
    return;
  return {
    id,
    line,
    start: instant(p.starttime),
    end: instant(p.endtime),
    kind: p.type === "ROAD_CLOSED" ? "closure" : "roadworks",
    road: string(p.street).replaceAll("_", " ") || undefined,
    description: textLines(
      p.direction === "ONE_DIRECTION" && "Un seul sens concerné",
      string(p.description),
    ),
  };
}

export const createParisSource = () =>
  noticeSource(
    {
      id: "paris",
      country: "FR",
      name: "Paris – événements de circulation",
      publisher: "Ville de Paris",
      license: "Licence Ouverte 1.0",
      homepage: "https://opendata.paris.fr/explore/dataset/circulation_evenement/",
      pollIntervalS: 900,
      maxDataAgeS: 10800,
    },
    async (ctx) => {
      const result = await table(
        "https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/circulation_evenement",
        ctx,
        paris,
      );
      // Etalab requires the producer and the last update, including on an individual report.
      if (result.dataAt)
        for (const n of result.notices)
          n.description.push(`Ville de Paris · ${new Date(result.dataAt).toISOString()}`);
      return result;
    },
  );

export function dortmund(p: Record<string, unknown>, planned: boolean): Notice | undefined {
  const point = fields(planned ? p.geo_point_2d : p.geografische_koordinate);
  const at = [point.lon, point.lat];
  const text = string(p.art_der_baumassnahme);
  if (
    !inside(at, [7.25, 51.35, 7.7, 51.68]) ||
    !text ||
    p.status !== (planned ? "geplant" : "tagesaktuell")
  )
    return;
  const start = midnight(string(p.von));
  return {
    id: noticeId(at, text, start),
    line: [at],
    start,
    end: midnight(string(p.bis), true),
    description: textLines(text, string(p.einschrankung)),
  };
}

export const createDortmundSource = () =>
  noticeSource(
    {
      id: "dortmund",
      country: "DE",
      name: "Dortmund – Baustellen",
      publisher: "Stadt Dortmund",
      license: "dl-de/zero-2-0",
      homepage: "https://open-data.dortmund.de/explore/dataset/fb66-baustellen-tagesaktuell/",
      pollIntervalS: DAY,
      maxAgeS: 2 * DAY,
      maxDataAgeS: 2 * DAY,
    },
    async (ctx) => {
      const base =
        "https://open-data.dortmund.de/api/explore/v2.1/catalog/datasets/fb66-baustellen-";
      const current = await table(`${base}tagesaktuell`, ctx, (p) => dortmund(p, false));
      const planned = await table(`${base}geplant`, ctx, (p) => dortmund(p, true));
      return {
        notices: [...current.notices, ...planned.notices.filter((n) => n.start > ctx.now())],
        dataAt: Math.min(current.dataAt ?? NaN, planned.dataAt ?? NaN),
      };
    },
  );

export function bologna(p: Record<string, unknown>): Notice | undefined {
  const point = fields(p.pinpoint);
  const at = [point.lon, point.lat];
  const road = string(p.address);
  const impact = string(p.trafficchangesmeasure);
  if (
    !inside(at, [11.2, 44.4, 11.5, 44.6]) ||
    p.status !== "In corso" ||
    !road ||
    !impact ||
    typeof p.id !== "number" ||
    !Number.isSafeInteger(p.id) ||
    p.id <= 0
  )
    return;
  return {
    id: String(p.id),
    line: [at],
    start: instant(p.effectivestartdate),
    end: instant(p.effectiveenddate),
    road,
    description: textLines(impact, string(p.visualizationnotes), string(p.description)),
  };
}

export const createBolognaSource = () =>
  noticeSource(
    {
      id: "bologna",
      country: "IT",
      name: "Bologna – lavori in corso",
      publisher: "Comune di Bologna, Settore Mobilità",
      license: "CC BY 4.0 · dati elaborati da OpenWebMap",
      homepage: "https://opendata.comune.bologna.it/explore/dataset/lavori-pubblici/",
      pollIntervalS: DAY,
      maxAgeS: 2 * DAY,
      maxDataAgeS: 2 * DAY,
    },
    (ctx) =>
      table(
        "https://opendata.comune.bologna.it/api/explore/v2.1/catalog/datasets/lavori-pubblici",
        ctx,
        bologna,
      ),
  );

export function parseSouthTyrol(value: unknown): Bulletin {
  const page = fields(value);
  if (!Array.isArray(page.Items) || page.TotalResults !== page.Items.length)
    throw new Error("incomplete announcements");
  const notices: Notice[] = [];
  for (const a of page.Items) {
    if (
      a?.Source !== "PROVINCE_BZ" ||
      a.Active !== true ||
      a.LicenseInfo?.License !== "CC0" ||
      a.LicenseInfo.ClosedData !== false ||
      !Array.isArray(a.TagIds) ||
      !a.TagIds.includes("traffic-event:road-work")
    )
      continue;
    const pos = a.Geo?.position;
    const at = [pos?.Longitude, pos?.Latitude];
    const id = string(a.Id);
    const description = textLines(string(a.Detail?.it?.BaseText), string(a.Detail?.de?.BaseText));
    if (
      !/^urn:announcements:provincebz:[\da-f-]+$/i.test(id) ||
      !description.length ||
      !inside(at, [10.3, 46.2, 12.55, 47.15]) ||
      /radroute|radweg|pista ciclabile/i.test(description.join(" "))
    )
      continue;
    notices.push({
      id,
      line: [at],
      description,
      start: instant(a.StartTime),
      end: instant(a.EndTime),
      changed: instant(a.LastChange),
    });
  }
  return { notices };
}

export const createSouthTyrolSource = () =>
  noticeSource(
    {
      id: "south-tyrol",
      country: "IT",
      name: "Alto Adige / Südtirol – cantieri / Baustellen",
      publisher: "Provincia autonoma di Bolzano / Autonome Provinz Bozen (Open Data Hub)",
      license: "CC0 1.0",
      homepage: "https://opendatahub.com/",
      pollIntervalS: 1800,
    },
    async (ctx) =>
      parseSouthTyrol(
        await json(
          "https://tourism.api.opendatahub.com/v1/Announcement?source=PROVINCE_BZ&pagesize=500&begin=" +
            encodeURIComponent(new Date(ctx.now()).toISOString()),
          ctx,
        ),
      ),
  );
