import { distanceM, type LngLat, lineLength } from "../lib/geo.ts";
import {
  type Contents,
  fromOwnProps,
  type ImportItem,
  makeItem,
  noteFrom,
  number,
  validLngLat,
} from "./item.ts";
import { localName, readXml } from "./xml.ts";

/** What some devices write as every waypoint's type: no group of the user's. */
const NO_GROUP = /^(?:user|wpt|waypoint)$/i;

/**
 * A GPX file: its waypoints as places, with the group (`<type>`) that OsmAnd and others put them
 * into, else the file's own name (Organic Maps writes a list a file), as their list.
 */
export function readGpx(xml: string): Contents {
  const items: ImportItem[] = [];
  let shapes = false;
  let own = false;
  let title = "";
  let point: { lngLat: LngLat | undefined; fields: Map<string, string[]> } | undefined;
  readXml(xml, {
    open(name, attr) {
      const tag = localName(name);
      if (tag === "gpx") own = attr("creator") === "OpenWebMap";
      else if (tag === "trk" || tag === "rte") shapes = true;
      else if (tag === "wpt")
        point = {
          lngLat: validLngLat(number(attr("lon")), number(attr("lat"))),
          fields: new Map(),
        };
    },
    close(name, text, parent) {
      const tag = localName(name);
      if (tag === "name" && localName(parent) === "metadata") title = text;
      if (!point) return;
      if (tag !== "wpt") {
        // (a link in it has a type of its own)
        const key = localName(parent) === "wpt" ? tag : localName(parent) === "link" ? "" : name;
        if (text && key) point.fields.set(key, [...(point.fields.get(key) ?? []), text]);
        return;
      }
      const { lngLat, fields } = point;
      point = undefined;
      const get = (key: string) => fields.get(key)?.[0];
      const group = !own && NO_GROUP.test(get("type") ?? "") ? undefined : get("type");
      const item = makeItem({
        name: get("name"),
        lngLat,
        ...(own
          ? {
              address: get("desc"),
              note: get("cmt"),
              extra: fromOwnProps({
                list: group,
                moreLists: fields.get("owm:moreLists"),
                ...Object.fromEntries(
                  ["category", "osm", "overture", "label", "ownLabel"].map((k) => [
                    k,
                    get(`owm:${k}`),
                  ]),
                ),
              }),
            }
          : {
              address: get("osmand:address"),
              note: noteFrom(get("desc"), get("cmt")),
              lists: [group ?? title],
            }),
      });
      if (item) items.push(item);
    },
  });
  return { items, shapes };
}

export const MAX_TRACK_FILE_BYTES = 10 * 1024 * 1024;

export interface GpxTrack {
  name: string;
  points: LngLat[];
  /** Original lines for display. Keep every segment, including overlaps and gaps. */
  segments: LngLat[][];
  distanceM: number;
}

/** Valhalla's limit for matching a track to the roads (service_limits.trace). */
export const MAX_TRACK_M = 195_000;

const JOIN_M = 100;

/** How many points of a to keep before b. A shared stretch can end at a fork well
 * before a ends. Require three identical points in order there, never just a crossing. */
function joinAt(a: GpxTrack, b: GpxTrack): number | undefined {
  const line = a.points;
  const start = b.points[0] as LngLat;
  const gap = distanceM(line.at(-1) as LngLat, start);
  const close = gap <= JOIN_M && gap < Math.min(a.distanceM, b.distanceM);
  const i = line.findLastIndex(([lon, lat]) => lon === start[0] && lat === start[1]);
  if (i > 0) {
    const tail = lineLength(line.slice(i));
    const shared =
      b.points.length > 3 &&
      [1, 2].every((offset) => {
        const p = b.points[offset] as LngLat;
        return line[i + offset]?.[0] === p[0] && line[i + offset]?.[1] === p[1];
      });
    // The continuation must extend the route, and leave most of the first section intact.
    if (tail < Math.min(a.distanceM / 2, b.distanceM) && (tail <= JOIN_M || shared)) return i;
  }
  return close ? line.length : undefined;
}

/** Some planners export one journey as named tracks in no particular order.
 * Only replace the choices if every track belongs to one unambiguous chain. */
function joinTracks(tracks: GpxTrack[]): GpxTrack[] {
  // Bound the pairwise search on large collections.
  if (tracks.length < 2 || tracks.length > 100) return tracks;
  const next = new Map<GpxTrack, { track: GpxTrack; cut: number }>();
  const incoming = new Set<GpxTrack>();
  for (const a of tracks) {
    for (const b of tracks) {
      if (a === b) continue;
      const cut = joinAt(a, b);
      if (cut === undefined) continue;
      if (next.has(a) || incoming.has(b)) return tracks;
      next.set(a, { track: b, cut });
      incoming.add(b);
    }
  }
  const starts = tracks.filter((t) => !incoming.has(t));
  let track = starts[0];
  if (starts.length !== 1 || !track) return tracks;
  const points: LngLat[] = [];
  let count = 0;
  while (track) {
    const link = next.get(track);
    for (const p of track.points.slice(0, link?.cut)) points.push(p);
    count++;
    track = link?.track;
  }
  if (count !== tracks.length) return tracks;
  const distanceM = lineLength(points);
  return distanceM <= MAX_TRACK_M
    ? [{ name: "", points, distanceM, segments: tracks.flatMap((t) => t.segments) }]
    : tracks;
}

/** Prefer tracks to routes since a file often carries both for the same way. */
export function parseTracks(xml: string): GpxTrack[] {
  const tracks: GpxTrack[] = [];
  const routes: GpxTrack[] = [];
  let title = "";
  let points: LngLat[] = [];
  let segments: LngLat[][] = [];
  let active: "trk" | "rte" | undefined;
  readXml(xml, {
    open(name, attr) {
      const tag = localName(name);
      if (tag === "trk" || tag === "rte") {
        active = tag;
        title = "";
        points = [];
        segments = [];
      } else if (active === "trk" && tag === "trkseg") {
        segments.push([]);
      } else if (active && tag === `${active}pt`) {
        const at = validLngLat(number(attr("lon")), number(attr("lat")));
        if (at) {
          points.push(at);
          segments.at(-1)?.push(at);
        }
      }
    },
    close(name, text, parent) {
      const tag = localName(name);
      if (tag === "name" && localName(parent) === active) title = text.slice(0, 200);
      if (tag !== active) return;
      active = undefined;
      const distanceM = lineLength(points);
      if (distanceM > 0) {
        (tag === "trk" ? tracks : routes).push({
          name: title,
          points,
          distanceM,
          segments: segments.length ? segments : [points],
        });
      }
    },
  });
  return tracks.length ? joinTracks(tracks) : routes;
}
