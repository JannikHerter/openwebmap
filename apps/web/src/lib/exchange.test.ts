import { describe, expect, it } from "vitest";
import { parsePlaces } from "../importer/geojson.ts";
import { readGpx } from "../importer/gpx.ts";
import { MAX_SAVED, type SavedPlace } from "../place/saved.ts";
import type { Place } from "../search/photon.ts";
import { mergePlaces, toGeoJSON } from "./exchange.ts";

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

  it("round-trips a place from Overture Maps through GeoJSON, with its source and id", () => {
    const practice: Place = {
      id: "overture:a1",
      name: "Zahnarzt",
      lngLat: [7.0612, 50.8853],
      tags: { "overture:source": "Foursquare", "overture:id": "a1" },
    };
    expect(JSON.parse(toGeoJSON([practice])).features[0].properties.overture).toBe("Foursquare/a1");
    expect(parsePlaces(toGeoJSON([practice]))).toEqual([practice]);
  });

  it("merges without duplicates", () => {
    const first = places[0] as Place;
    expect(mergePlaces([first], places).saved.map((p) => p.id)).toEqual([
      "w123",
      "pin:4.900300,52.379100",
    ]);
  });

  it("recognises a search result in its GeoJSON backup before counting free slots", () => {
    const station: SavedPlace = {
      id: "N3856100103",
      osm: { type: "node", id: 3856100103 },
      name: "Berlin Central Station",
      lngLat: [13.3696614, 52.5249451],
      label: "home",
      list: "City trip",
      note: "Meet at platform 1",
    };
    const backup = parsePlaces(toGeoJSON([station]));
    expect(mergePlaces([station], backup)).toEqual({
      saved: [station],
      added: 0,
      updated: 0,
      skipped: 0,
    });

    // Same name, coordinates and number, but a way is distinct from a node.
    const way: Place = {
      id: "w3856100103",
      osm: { type: "way", id: 3856100103 },
      name: station.name,
      lngLat: station.lngLat,
    };
    const saved = [
      station,
      ...Array.from({ length: MAX_SAVED - 2 }, (_, i) => ({
        id: `other-${i}`,
        name: "Other",
        lngLat: station.lngLat,
      })),
    ];
    expect(mergePlaces(saved, [...backup, way, way, ...backup])).toEqual({
      saved: [...saved, way],
      added: 1,
      updated: 0,
      skipped: 0,
    });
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
    expect(readGpx(gpx).items.map((p) => p.name)).toEqual(["Köln"]);
  });
});
