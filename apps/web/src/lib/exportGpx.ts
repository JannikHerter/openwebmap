import { ownProps } from "../importer/item.ts";
import type { SavedPlace } from "../place/saved.ts";

// Only Directions and Settings write GPX. Keep the writers out of the first map download.
function xmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The first list is the waypoint's group, as other apps read it; the rest only we know. */
export function toGPX(places: SavedPlace[]): string {
  const wpts = places
    .map((p) => {
      const tag = (name: string, text: string | undefined) =>
        text ? `<${name}>${xmlEscape(text)}</${name}>` : "";
      const { list: _, ...own } = ownProps(p);
      const more = Object.entries(own).flatMap(([key, value]) =>
        [value].flat().map((v) => tag(`owm:${key}`, v)),
      );
      const parts = [
        tag("name", p.name),
        tag("cmt", p.note),
        tag("desc", p.address),
        tag("type", p.list),
        more.length ? `<extensions>${more.join("")}</extensions>` : "",
      ];
      return `  <wpt lat="${p.lngLat[1].toFixed(7)}" lon="${p.lngLat[0].toFixed(7)}">\n    ${parts.filter(Boolean).join("\n    ")}\n  </wpt>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="OpenWebMap" xmlns="http://www.topografix.com/GPX/1/1" xmlns:owm="https://openwebmap.org/gpx/1">\n${wpts}\n</gpx>\n`;
}

/** A route as a GPX track (+ its waypoints), for bike computers, navigation apps, archive. */
export function toGPXRoute(
  name: string,
  shape: Array<[number, number]>,
  waypoints: Array<{ name: string; lngLat: [number, number] }>,
): string {
  const wpts = waypoints
    .map(
      (w) =>
        `  <wpt lat="${w.lngLat[1].toFixed(7)}" lon="${w.lngLat[0].toFixed(7)}">\n    <name>${xmlEscape(w.name)}</name>\n  </wpt>`,
    )
    .join("\n");
  const pts = shape
    .map(([lon, lat]) => `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="OpenWebMap" xmlns="http://www.topografix.com/GPX/1/1">\n  <metadata><name>${xmlEscape(name)}</name></metadata>\n${wpts}\n  <trk>\n    <name>${xmlEscape(name)}</name>\n    <trkseg>\n${pts}\n    </trkseg>\n  </trk>\n</gpx>\n`;
}
