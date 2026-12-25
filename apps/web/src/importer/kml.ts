import type { LngLat } from "../lib/geo.ts";
import { cleanName } from "../place/lists.ts";
import { type Contents, makeItem, number, validLngLat } from "./item.ts";
import { type Line, LineReader } from "./shapes.ts";
import { localName, plainText, readXml } from "./xml.ts";

const CONTAINERS = new Set(["Document", "Folder"]);
const SHAPES = new Set(["LineString", "LinearRing", "Polygon", "Track", "MultiTrack"]);

/** "6.9,50.9,120 6.91,50.91,125 …": the coordinates of a line or an outline. */
function readLine(coordinates: string): Line | undefined {
  const line = new LineReader();
  for (const point of coordinates.split(/\s+/)) {
    const [lon, lat, height] = point.split(",", 3);
    line.add(validLngLat(number(lon), number(lat)), number(height));
  }
  return line.done();
}

/**
 * A KML file (Google My Maps, Google Earth, Organic Maps): its placemarks that are points, on a
 * list called like the folder they are in, or the document if they are in none. The other
 * placemarks are the drawing.
 */
export function readKml(xml: string): Contents {
  type Container = { name: string };
  const marks: Array<{
    fields: Map<string, string>;
    shape: boolean;
    lines: Line[];
    areas: LngLat[][][];
    folder?: Container;
  }> = [];
  const containers: Container[] = [];
  /** Nameless folders, each with what it lies in; the inner ones first. */
  const unnamed: Array<[Container, Container]> = [];
  let mark: (typeof marks)[number] | undefined;
  let shapes = false;
  /** The outline and the holes of the area being read. */
  let rings: LngLat[][] | undefined;
  let hole = false;
  let track = new LineReader();
  const whole = readXml(xml, {
    open(name) {
      const tag = localName(name);
      if (CONTAINERS.has(tag)) containers.push({ name: "" });
      else if (tag === "Placemark") {
        const folder = containers.at(-1);
        mark = {
          fields: new Map(),
          shape: false,
          lines: [],
          areas: [],
          ...(folder ? { folder } : {}),
        };
        marks.push(mark);
      } else if (SHAPES.has(tag)) {
        shapes = true;
        if (mark) mark.shape = true;
        if (tag === "Polygon") rings = [];
        else if (tag === "Track") track = new LineReader();
      } else if (tag === "innerBoundaryIs" || tag === "outerBoundaryIs")
        hole = tag === "innerBoundaryIs";
    },
    close(name, text, parentName) {
      const tag = localName(name);
      const parent = localName(parentName);
      const folder = containers.at(-1);
      if (mark && tag === "coordinates" && parent !== "Point") {
        const line = readLine(text);
        if (parent !== "LinearRing" || !rings) {
          if (line) mark.lines.push(line);
        } else if (line && line.points.length > 2) {
          if (hole) rings.push(line.points);
          else rings.unshift(line.points);
        }
      } else if (tag === "coord") {
        const [lon, lat, height] = text.split(/\s+/, 3);
        track.add(validLngLat(number(lon), number(lat)), number(height));
      } else if (tag === "Track") {
        const line = track.done();
        if (line) mark?.lines.push(line);
      } else if (tag === "Polygon") {
        if (rings?.length) mark?.areas.push(rings);
        rings = undefined;
      } else if (tag === "Placemark") mark = undefined;
      else if (CONTAINERS.has(tag)) {
        const around = containers.at(-2);
        if (folder && !folder.name && around) unnamed.push([folder, around]);
        containers.pop();
      } else if (tag === "name" && CONTAINERS.has(parent) && folder) folder.name = text;
      else if (mark && text && (parent === "Placemark" || parent === "Point"))
        if (!mark.fields.has(tag)) mark.fields.set(tag, text);
    },
  });
  for (const [folder, around] of unnamed.reverse()) folder.name = around.name;
  const items = marks.flatMap(({ fields, shape, folder }) => {
    const [lon, lat] = (fields.get("coordinates") ?? "").split(/\s/, 1)[0]?.split(",") ?? [];
    const lngLat = validLngLat(number(lon), number(lat));
    // a line or an area is no place that lacks its position
    if (shape && !lngLat) return [];
    const item = makeItem({
      name: fields.get("name"),
      lngLat,
      address: fields.get("address"),
      note: plainText(fields.get("description") ?? ""),
      lists: [folder?.name],
    });
    return item ? [item] : [];
  });
  const drawing = marks.flatMap(({ fields, lines, areas }) =>
    lines.length || areas.length
      ? [{ name: cleanName(fields.get("name") ?? "", 200), lines, areas }]
      : [],
  );
  return { items, shapes, drawing, damaged: !whole };
}
