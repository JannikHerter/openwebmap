import { germanTime, localParts } from "../schedule.ts";
import { child, childrenNamed, path, textOf, type XmlNode } from "../xml.ts";
import { download, inside, type Notice, noticeId, noticeSource, xml } from "./notices.ts";

const MADRID = "Europe/Madrid";
const WALES = "Europe/London";

function local(value: string, zone: string) {
  const match = /^(\d\d)\/(\d\d)\/(\d{4}) (\d{1,2}):(\d\d)$/.exec(value);
  if (!match) return NaN;
  const [, day, month, year, h, m] = match.map(Number);
  if (!year || !month || !day || h === undefined || m === undefined) return NaN;
  const t = germanTime(year, month, day, h, m, zone);
  const p = localParts(t, zone);
  return p.year === year && p.month === month && p.day === day && p.hour === h && p.minute === m
    ? t
    : NaN;
}

const minuteOfDay = (t: number, zone: string) => {
  const p = localParts(t, zone);
  return p.hour * 60 + p.minute;
};

/** A repeated shift must agree with both endpoints. Keep only the current or
 * next shift, never the gap between two nights. */
function shift(start: number, end: number, from: number, to: number, zone: string, now: number) {
  if (
    !(start < end && end > now) ||
    from === to ||
    from !== minuteOfDay(start, zone) ||
    to !== minuteOfDay(end, zone)
  )
    return;
  const { year, month, day } = localParts(Math.max(start, now), zone);
  for (const offset of [-1, 0, 1]) {
    const a = germanTime(year, month, day + offset, 0, from, zone);
    const b = germanTime(year, month, day + offset + Number(to < from), 0, to, zone);
    if (a >= start && b <= end && b > now) return { start: a, end: b };
  }
}

export function parseMadrid(doc: XmlNode, now: number): Notice[] {
  const notices: Notice[] = [];
  for (const item of childrenNamed(doc, "Placemark")) {
    const entry = childrenNamed(child(item, "ExtendedData"), "Data").find(
      (n) => n.attrs.name === "Nombre",
    );
    const text = textOf(child(entry, "Value"));
    const coords = textOf(path(item, "Point", "coordinates"))?.split(",");
    if (!text || !coords || ![2, 3].includes(coords.length)) continue;
    const at = coords.slice(0, 2).map(Number);
    const dates = /\[Inicio: ([^\]]+)\]\s*\[Final: ([^\]]+)\]$/.exec(text);
    if (
      !dates ||
      !inside(at, [-3.95, 40.28, -3.48, 40.65]) ||
      !/obras|trabajos|mantenimiento/i.test(text)
    )
      continue;
    const start = local(dates[1] ?? "", MADRID),
      end = local(dates[2] ?? "", MADRID);
    const hours = /en horario (?:nocturno )?de (\d\d?):(\d\d) a (\d\d?):(\d\d) horas/i.exec(text);
    if (
      /según|festiv|laborable|lunes|martes|miércoles|jueves|viernes|sábado|domingo|excepto/i.test(
        text.slice(0, dates.index),
      )
    )
      continue;
    let window = { start, end };
    if (hours) {
      const next = shift(
        start,
        end,
        Number(hours[1]) * 60 + Number(hours[2]),
        Number(hours[3]) * 60 + Number(hours[4]),
        MADRID,
        now,
      );
      if (!next) continue;
      window = next;
    } else if (/horario|nocturn|\d+:\d\d/i.test(text.slice(0, dates.index))) continue;
    notices.push({ id: noticeId(at, text), line: [at], description: [text], ...window });
  }
  return notices;
}

export const createMadridWorksSource = () =>
  noticeSource(
    {
      id: "madrid-works",
      country: "ES",
      name: "Madrid – incidencias en vía pública",
      publisher: "Ayuntamiento de Madrid",
      license: "CC BY 4.0 · datos adaptados por OpenWebMap",
      homepage: "https://datos.madrid.es/dataset/208252-0-incidencias-viapublica-mapa",
      pollIntervalS: 300,
      maxDataAgeS: 1800,
    },
    async (ctx) => {
      const file = await download("https://informo.madrid.es/informo/tmadrid/PTINFO.kml", ctx);
      const doc = await xml(file.bytes, "Document");
      if (textOf(child(doc, "name")) !== "PTINFO.kml")
        throw new Error("not the Madrid incident file");
      return { notices: parseMadrid(doc, ctx.now()), dataAt: file.modified };
    },
  );

export function parseWales(channel: XmlNode, now: number): Notice[] {
  const notices: Notice[] = [];
  for (const item of childrenNamed(channel, "item")) {
    const id = textOf(child(item, "guid"));
    const text = textOf(child(item, "description"));
    const title = textOf(child(item, "title"));
    const point = textOf(child(item, "point"))?.split(/\s+/).map(Number).reverse();
    if (
      !id ||
      !/^[\w.-]{1,120}$/.test(id) ||
      !title ||
      !text ||
      !inside(point, [-5.5, 51.3, -2.5, 53.5])
    )
      continue;
    const dates =
      /Start time:\s*(\d+\/\d+\/\d+ \d+:\d+)\s*, End Date:\s*(\d+\/\d+\/\d+ \d+:\d+),.*Source: Welsh Government,/.exec(
        text,
      );
    if (!dates) continue;
    const start = local(dates[1] ?? "", WALES),
      end = local(dates[2] ?? "", WALES);
    const hours = / : \d\d\/\d\d\/\d\d-\d\d\/\d\d\/\d\d (\d\d)(\d\d)-(\d\d)(\d\d) : /.exec(title);
    let window = { start, end };
    if (hours) {
      const next = shift(
        start,
        end,
        Number(hours[1]) * 60 + Number(hours[2]),
        Number(hours[3]) * 60 + Number(hours[4]),
        WALES,
        now,
      );
      if (!next) continue;
      window = next;
    } else if (end - start > 24 * 3600_000) continue;
    notices.push({ id, line: [point], description: [title], ...window });
  }
  return notices;
}

export const createWalesSource = () =>
  noticeSource(
    {
      id: "wales",
      country: "GB",
      name: "Traffic Wales – roadworks",
      publisher: "Traffic Wales © Crown copyright",
      license: "OGL 3.0",
      homepage: "https://traffic.wales/developers",
      pollIntervalS: 300,
      maxDataAgeS: 1800,
    },
    async (ctx) => {
      const file = await download("https://traffic.wales/feeds/roadworks/rss.xml", ctx);
      const channel = await xml(file.bytes, "channel");
      if (textOf(child(channel, "title")) !== "Traffic Wales RSS for Roadworks")
        throw new Error("not the Traffic Wales works feed");
      return { notices: parseWales(channel, ctx.now()), dataAt: file.modified };
    },
  );
