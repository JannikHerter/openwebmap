import { describe, expect, it } from "vitest";
import { parseTracks } from "./gpx.ts";

describe("parseTracks", () => {
  it("reads track points in order, whichever way the attributes are written", () => {
    const gpx = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="50.94" lon="6.95"><ele>50</ele></trkpt>
      <trkpt lon='6.96' lat='50.95'/>
    </trkseg></trk></gpx>`;
    expect(parseTracks(gpx)[0]?.points).toEqual([
      [6.95, 50.94],
      [6.96, 50.95],
    ]);
  });
  it("prefers the track when a file has a route for the same way too", () => {
    const gpx =
      '<gpx><rte><rtept lat="1" lon="1"/><rtept lat="2" lon="2"/></rte><trk><trkseg><trkpt lat="3" lon="3"/><trkpt lat="4" lon="4"/></trkseg></trk></gpx>';
    expect(parseTracks(gpx)[0]?.points).toEqual([
      [3, 3],
      [4, 4],
    ]);
  });
  it("reads routes as well", () => {
    const gpx = '<gpx><rte><rtept lat="1" lon="2"/><rtept lat="2" lon="3"/></rte></gpx>';
    expect(parseTracks(gpx)[0]?.points).toEqual([
      [2, 1],
      [3, 2],
    ]);
  });
  it("keeps tracks separate and ignores point names and unusable tracks", () => {
    const gpx = `<gpx>
      <trk><name>A &amp; B</name><trkseg><trkpt lat="48" lon="9"><name>Hill</name></trkpt><trkpt lat="48.01" lon="9"/></trkseg></trk>
      <trk><name>One point</name><trkseg><trkpt lat="48" lon="10"/></trkseg></trk>
      <trk><trkseg><trkpt lat="51" lon="9"/><trkpt lat="51.01" lon="9"/></trkseg></trk>
    </gpx>`;
    const tracks = parseTracks(gpx);
    expect(tracks.map((t) => t.name)).toEqual(["A & B", ""]);
    expect(tracks.map((t) => Math.round(t.distanceM))).toEqual([1112, 1112]);
  });
  it("skips broken points and ignores waypoints", () => {
    const gpx =
      '<gpx><wpt lat="9" lon="9"/><trk><trkseg><trkpt lat="x" lon="1"/><trkpt lat="95" lon="1"/></trkseg></trk></gpx>';
    expect(parseTracks(gpx)).toEqual([]);
  });
});
