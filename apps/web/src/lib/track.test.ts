import { describe, expect, it } from "vitest";
import { parseTrack } from "./exchange.ts";

describe("parseTrack", () => {
  it("reads track points in order, whichever way the attributes are written", () => {
    const gpx = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="50.94" lon="6.95"><ele>50</ele></trkpt>
      <trkpt lon='6.96' lat='50.95'/>
    </trkseg></trk></gpx>`;
    expect(parseTrack(gpx)).toEqual([
      [6.95, 50.94],
      [6.96, 50.95],
    ]);
  });
  it("prefers the track when a file has a route for the same way too", () => {
    const gpx =
      '<gpx><rte><rtept lat="1" lon="1"/><rtept lat="2" lon="2"/></rte><trk><trkseg><trkpt lat="3" lon="3"/><trkpt lat="4" lon="4"/></trkseg></trk></gpx>';
    expect(parseTrack(gpx)).toEqual([
      [3, 3],
      [4, 4],
    ]);
  });
  it("reads routes as well", () => {
    expect(parseTrack('<gpx><rte><rtept lat="1" lon="2"/></rte></gpx>')).toEqual([[2, 1]]);
  });
  it("skips broken points and ignores waypoints", () => {
    const gpx =
      '<gpx><wpt lat="9" lon="9"/><trkpt lat="x" lon="1"/><trkpt lat="95" lon="1"/></gpx>';
    expect(parseTrack(gpx)).toEqual([]);
  });
});
