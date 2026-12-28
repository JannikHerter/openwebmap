import { type LngLat, lineLength } from "../lib/geo.ts";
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
  distanceM: number;
}

/**
 * Each track is a separate choice. Joining them in file order would route across gaps
 * and count those jumps against the router's distance limit. Prefer tracks to routes
 * since a file often carries both for the same way.
 */
export function parseTracks(xml: string): GpxTrack[] {
  const tracks: GpxTrack[] = [];
  const routes: GpxTrack[] = [];
  let title = "";
  let points: LngLat[] = [];
  let active: "trk" | "rte" | undefined;
  readXml(xml, {
    open(name, attr) {
      const tag = localName(name);
      if (tag === "trk" || tag === "rte") {
        active = tag;
        title = "";
        points = [];
      } else if (active && tag === `${active}pt`) {
        const at = validLngLat(number(attr("lon")), number(attr("lat")));
        if (at) points.push(at);
      }
    },
    close(name, text, parent) {
      const tag = localName(name);
      if (tag === "name" && localName(parent) === active) title = text.slice(0, 200);
      if (tag !== active) return;
      active = undefined;
      const distanceM = lineLength(points);
      if (distanceM > 0) (tag === "trk" ? tracks : routes).push({ name: title, points, distanceM });
    },
  });
  return tracks.length ? tracks : routes;
}
