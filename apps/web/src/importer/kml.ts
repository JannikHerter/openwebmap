import { type Contents, makeItem, number, validLngLat } from "./item.ts";
import { localName, plainText, readXml } from "./xml.ts";

const CONTAINERS = new Set(["Document", "Folder"]);
const SHAPES = new Set(["LineString", "LinearRing", "Polygon", "Track", "MultiTrack"]);

/**
 * A KML file (Google My Maps, Google Earth, Organic Maps): its placemarks that are points, on a
 * list called like the folder they are in, or the document if they are in none.
 */
export function readKml(xml: string): Contents {
  type Container = { name: string };
  const marks: Array<{ fields: Map<string, string>; shape: boolean; folder?: Container }> = [];
  const containers: Container[] = [];
  /** Nameless folders, each with what it lies in; the inner ones first. */
  const unnamed: Array<[Container, Container]> = [];
  let mark: (typeof marks)[number] | undefined;
  let shapes = false;
  readXml(xml, {
    open(name) {
      const tag = localName(name);
      if (CONTAINERS.has(tag)) containers.push({ name: "" });
      else if (tag === "Placemark") {
        const folder = containers.at(-1);
        mark = { fields: new Map(), shape: false, ...(folder ? { folder } : {}) };
        marks.push(mark);
      } else if (SHAPES.has(tag)) {
        shapes = true;
        if (mark) mark.shape = true;
      }
    },
    close(name, text, parentName) {
      const tag = localName(name);
      const parent = localName(parentName);
      const folder = containers.at(-1);
      if (tag === "Placemark") mark = undefined;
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
  return { items, shapes };
}
