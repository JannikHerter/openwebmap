import { describe, expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { mergePlaces, parsePlaces, toGeoJSON, toGPX } from "./exchange.ts";

const places: Place[] = [
  {
    id: "w123",
    name: "Brauhaus Früh am Dom",
    lngLat: [6.9578, 50.9405],
    address: "Am Hof 12-18, 50667 Köln",
    category: "amenity=restaurant",
    osm: { type: "way", id: 123 },
  },
  { id: "pin:4.900300,52.379100", name: 'Bar "<Tom & Jerry>"', lngLat: [4.9003, 52.3791] },
];

describe("place export/import", () => {
  it("round-trips through GeoJSON, keeping OSM ids", () => {
    expect(parsePlaces(toGeoJSON(places))).toEqual(places);
  });

  it("round-trips names and coordinates through GPX (escaping markup)", () => {
    const gpx = toGPX(places);
    expect(gpx).toContain("&lt;Tom &amp; Jerry&gt;");
    const back = parsePlaces(gpx);
    expect(back.map((p) => p.name)).toEqual(places.map((p) => p.name));
    expect(back[0]?.lngLat[0]).toBeCloseTo(6.9578, 6);
    expect(back[0]?.address).toBe("Am Hof 12-18, 50667 Köln");
  });

  it("reads KML placemarks from other apps and skips non-points", () => {
    const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
      <Placemark><name><![CDATA[Café Reichard]]></name><Point><coordinates>6.9567,50.9409,0</coordinates></Point></Placemark>
      <Placemark><name>Track</name><LineString><coordinates>1,2 3,4</coordinates></LineString></Placemark>
    </Document></kml>`;
    const result = parsePlaces(kml);
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe("Café Reichard");
    expect(result[0]?.lngLat).toEqual([6.9567, 50.9409]);
  });

  it("ignores invalid coordinates and garbage", () => {
    expect(parsePlaces('<gpx><wpt lat="999" lon="1"><name>x</name></wpt></gpx>')).toEqual([]);
    expect(parsePlaces("not a file")).toEqual([]);
    expect(parsePlaces("{broken")).toEqual([]);
  });

  it("merges without duplicates", () => {
    const first = places[0] as Place;
    expect(mergePlaces([first], places).saved.map((p) => p.id)).toEqual([
      "w123",
      "pin:4.900300,52.379100",
    ]);
  });
});

describe("route GPX", () => {
  it("writes the track and the stops", async () => {
    const { toGPXRoute } = await import("./exchange.ts");
    const gpx = toGPXRoute(
      "Köln → Bonn",
      [
        [6.96, 50.94],
        [7.1, 50.74],
      ],
      [{ name: "Köln", lngLat: [6.96, 50.94] }],
    );
    expect(gpx).toContain('<trkpt lat="50.740000" lon="7.100000"/>');
    expect(gpx).toContain("<name>Köln → Bonn</name>");
    expect(parsePlaces(gpx).map((p) => p.name)).toEqual(["Köln"]);
  });
});
