import { parseDatex3Record } from "../datex3.ts";
import type { Stretch } from "../stretch.ts";
import { child, childrenNamed, descendants, path, textOf, type XmlNode } from "../xml.ts";
import {
  type Bulletin,
  DAY,
  download,
  inside,
  instant,
  type Notice,
  noticeId,
  noticeSource,
  xml,
} from "./notices.ts";
import { textLines } from "./sites.ts";
import { forEachConcurrent } from "./types.ts";

function* records(payload: XmlNode, now: number) {
  if (payload.attrs.type?.split(":").at(-1) !== "SituationPublication")
    throw new Error("not a situation publication");
  for (const situation of childrenNamed(payload, "situation")) {
    const header = child(situation, "headerInformation");
    const id = situation.attrs.id;
    if (
      !id ||
      textOf(child(header, "informationStatus")) !== "real" ||
      textOf(child(header, "confidentiality")) !== "noRestriction"
    )
      continue;
    for (const node of childrenNamed(situation, "situationRecord")) {
      const r = parseDatex3Record(node, { now });
      if (
        !r ||
        r.ended ||
        r.probability !== "certain" ||
        r.validityStatus !== "definedByValidityTimeSpec" ||
        r.partTime ||
        (r.actionStatus && r.actionStatus !== "implemented")
      )
        continue;
      const start = instant(r.startsAt),
        end = instant(r.endsAt);
      if (!(start < end && end > now)) continue;
      // PCH repeats the overall window in a single validPeriod. No recurring or
      // exceptional dates may be expanded to the enclosing construction period.
      const periods = descendants(node, "validPeriod");
      if (
        periods.some(
          (p) =>
            instant(textOf(child(p, "startOfPeriod"))) !== start ||
            instant(textOf(child(p, "endOfPeriod"))) !== end ||
            p.children.some((c) => c.name.startsWith("recurring")),
        )
      )
        continue;
      yield { id, node, r, start, end, changed: instant(r.versionAt) };
    }
  }
}

export function parseCopenhagen(payload: XmlNode, now: number): Bulletin {
  const events = new Map<string, Notice>();
  for (const { id, node, r, start, end, changed } of records(payload, now)) {
    const management = r.type === "RoadOrCarriagewayOrLaneManagement";
    if (!management && !["MaintenanceWorks", "PublicEvent", "DisturbanceActivity"].includes(r.type))
      continue;
    const gml = path(node, "locationReference", "gmlLineString");
    const line = r.lines[0];
    if (
      !line ||
      gml?.attrs.srsName !== "EPSG:4258" ||
      gml.attrs.srsDimension !== "2" ||
      textOf(child(gml, "posList"))?.split(/\s+/).length !== 2 * line.length ||
      !line.every((p) => inside(p, [12.4, 55.55, 12.8, 55.8]))
    )
      continue;
    const place = textOf(
      descendants(node, "locationDescription").flatMap((n) => descendants(n, "value"))[0],
    );
    const closed =
      management &&
      r.subtype === "roadClosed" &&
      r.compliance === "mandatory" &&
      !child(node, "forVehiclesWithCharacteristicsOf");
    // Both records share their geometry and dates. Don't let their order or
    // numberOfOperationalLanes decide the impact.
    const key = noticeId(id, start, end, line);
    const old = events.get(key);
    const works = r.type === "MaintenanceWorks" || old?.kind === "roadworks";
    const kind = closed || old?.kind === "closure" ? "closure" : works ? "roadworks" : "other";
    const lane = (management && r.subtype === "laneClosures") || old?.measure === "laneClosures";
    events.set(key, {
      id: key,
      start,
      end,
      changed,
      line,
      kind,
      measure:
        kind === "closure"
          ? "roadClosed"
          : lane
            ? "laneClosures"
            : kind === "other"
              ? "RoadOrCarriagewayOrLaneManagement"
              : undefined,
      title: kind === "other" ? "Trafikmelding" : undefined,
      description: textLines(place, ...(old?.description ?? []), ...r.comments),
    });
  }
  return {
    notices: [...events.values()],
    dataAt: instant(textOf(child(payload, "publicationTime"))),
  };
}

export const createCopenhagenSource = () =>
  noticeSource(
    {
      id: "copenhagen",
      country: "DK",
      name: "København – trafikmeldinger",
      publisher: "Københavns Kommune",
      license: "CC BY 4.0 · bearbejdet af OpenWebMap",
      homepage: "https://du-portal-ui.dataudveksler.app.vd.dk/data/1243/overview",
      pollIntervalS: DAY,
      maxAgeS: 2 * DAY,
      maxDataAgeS: 2 * DAY,
    },
    async (ctx) =>
      parseCopenhagen(
        await xml(
          (await download("https://kbhkort.kk.dk/media/datex2/trafikmelding.xml", ctx)).bytes,
          "payload",
        ),
        ctx.now(),
      ),
  );

interface Works extends Notice {
  stretch: Stretch;
}

export function parsePch(payload: XmlNode, now: number) {
  const notices: Works[] = [];
  for (const { node, r, start, end, changed } of records(payload, now)) {
    const stretch = r.stretch;
    const road = stretch?.road;
    // CITA already covers the autoroutes and their interchange ramps.
    if (
      !stretch ||
      !road ||
      !/^(?:CR|N)\d+[A-Z]?$/i.test(road) ||
      ![stretch.from, stretch.to].every((p) => inside(p, [5.7, 49.4, 6.6, 50.2]))
    )
      continue;
    const blocked =
      textOf(path(node, "impact", "trafficConstrictionType")) === "roadBlocked" &&
      !child(node, "forVehiclesWithCharacteristicsOf");
    if (!blocked && r.type !== "MaintenanceWorks" && r.type !== "ConstructionWorks") continue;
    notices.push({
      // The record id repeats on different roads and sometimes on the same road.
      id: noticeId(r.id, road, stretch.from, stretch.to),
      stretch,
      line: [stretch.from],
      road,
      start,
      end,
      changed,
      description: textLines(...r.comments.filter((c) => c !== "Titre:Nouvelle tape")),
      kind: blocked ? "closure" : "roadworks",
    });
  }
  return { notices, dataAt: instant(textOf(child(payload, "publicationTime"))) };
}

export const createPchSource = () =>
  noticeSource(
    {
      id: "pch",
      country: "LU",
      name: "PCH – chantiers (N, CR)",
      publisher: "Administration des ponts et chaussées",
      license: "CC0 1.0",
      homepage: "https://data.public.lu/en/datasets/pch-les-chantiers-actuels/",
      pollIntervalS: DAY,
      maxAgeS: 2 * DAY,
      maxDataAgeS: 2 * DAY,
    },
    async (ctx) => {
      const read = async (when: string) => {
        const file = await download(
          `https://www.cita.lu/info_trafic/datex/chantier${when}Datex.xml`,
          ctx,
        );
        return parsePch(await xml(file.bytes, "payloadPublication"), ctx.now());
      };
      const current = await read("Actuel");
      const planned = await read("Futur");
      const notices = [...current.notices, ...planned.notices];
      // Draw only a trace confirmed on the named road. Otherwise keep its first
      // point. Nothing here indicates which direction to close.
      await forEachConcurrent(notices, 2, async (n) => {
        try {
          const match = await ctx.matcher.place(n.stretch);
          if (match) n.line = match.shape;
        } catch {
          /* the point also works without the router */
        }
      });
      return { notices, dataAt: Math.min(current.dataAt, planned.dataAt) };
    },
  );
