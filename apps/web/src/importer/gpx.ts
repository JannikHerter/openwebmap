import type { LngLat } from "../lib/geo.ts";
import { cleanName } from "../place/lists.ts";
import {
  type Contents,
  fromOwnProps,
  type ImportItem,
  makeItem,
  noteFrom,
  number,
  validLngLat,
} from "./item.ts";
import { LineReader, type Shape } from "./shapes.ts";
import { localName, readXml } from "./xml.ts";

/** What some devices write as every waypoint's type: no group of the user's. */
const NO_GROUP = /^(?:user|wpt|waypoint)$/i;

/**
 * A GPX file: its waypoints as places, with the group (`<type>`) that OsmAnd and others put them
 * into, else the file's own name (Organic Maps writes a list a file), as their list. Its tracks
 * and routes are the drawing.
 */
export function readGpx(xml: string): Contents {
  const items: ImportItem[] = [];
  let shapes = false;
  const drawing: Shape[] = [];
  /** The track or route being read, its segment, and the point that waits for its height. */
  let track: Shape | undefined;
  let line = new LineReader();
  let next: { at: LngLat | undefined; height: number } | undefined;
  const endLine = () => {
    const done = line.done();
    if (done) track?.lines.push(done);
    line = new LineReader();
  };
  const endTrack = () => {
    endLine();
    if (track?.lines.length) drawing.push(track);
    track = undefined;
  };
  let own = false;
  let title = "";
  let point: { lngLat: LngLat | undefined; fields: Map<string, string[]> } | undefined;
  const whole = readXml(xml, {
    open(name, attr) {
      const tag = localName(name);
      if (tag === "gpx") own = attr("creator") === "OpenWebMap";
      else if (tag === "trkpt" || tag === "rtept")
        next = { at: validLngLat(number(attr("lon")), number(attr("lat"))), height: Number.NaN };
      else if (tag === "trk" || tag === "rte") {
        shapes = true;
        track = { name: "", lines: [], areas: [] };
      } else if (tag === "wpt")
        point = {
          lngLat: validLngLat(number(attr("lon")), number(attr("lat"))),
          fields: new Map(),
        };
    },
    close(name, text, parent) {
      const tag = localName(name);
      if (tag === "name") {
        const of = localName(parent);
        if (of === "metadata") title = text;
        else if (track && (of === "trk" || of === "rte")) track.name = cleanName(text, 200);
      }
      if (next) {
        if (tag === "ele") next.height = number(text);
        else if (tag === "trkpt" || tag === "rtept") {
          line.add(next.at, next.height);
          next = undefined;
        }
      } else if (tag === "trkseg") endLine();
      else if (tag === "trk" || tag === "rte") endTrack();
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
  // (a recording that was cut off: what there is of it)
  if (!whole) endTrack();
  return { items, shapes, drawing, damaged: !whole };
}

/**
 * Points of the track in a GPX file, in order; a route (`rtept`) only if there is no track,
 * since files often carry both for the same way.
 */
export function parseTrack(xml: string): LngLat[] {
  const points: Record<string, LngLat[]> = { trkpt: [], rtept: [] };
  readXml(xml, {
    open(name, attr) {
      const line = points[localName(name)];
      const at = line && validLngLat(number(attr("lon")), number(attr("lat")));
      if (at) line.push(at);
    },
  });
  const { trkpt = [], rtept = [] } = points;
  return trkpt.length >= 2 ? trkpt : rtept;
}
