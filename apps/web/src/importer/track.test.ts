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
  const section = (...latitudes: number[]) =>
    `<trk><trkseg>${latitudes.map((lat) => `<trkpt lat="${lat}" lon="9"/>`).join("")}</trkseg></trk>`;

  it("orders the whole chain, keeping small gaps and using a shared stretch only once", () => {
    const first = section(48, 48.01);
    const middle = section(48.0106, 48.03, 48.031, 48.032, 48.04);
    const last = section(48.03, 48.031, 48.032, 48.05);
    const tracks = parseTracks(`<gpx>${last}${first}${middle}</gpx>`);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.points.map((p) => p[1])).toEqual([
      48, 48.01, 48.0106, 48.03, 48.031, 48.032, 48.05,
    ]);
    expect(Math.round(tracks[0]?.distanceM ?? 0)).toBe(5560);
  });

  it("keeps the original choices for branches, cycles, crossings and overlong chains", () => {
    const first = section(48, 48.01);
    const second = section(48.01, 48.02);
    for (const list of [
      [first, second, section(48.01, 48.03)],
      [first, section(48.01, 48)],
      [first, second, section(49, 49.01), section(49.01, 49)],
      [section(48, 48.02, 48.03), section(48.02, 48.04)],
      [section(48, 49), section(49, 50)],
    ]) {
      expect(parseTracks(`<gpx>${list.join("")}</gpx>`)).toHaveLength(list.length);
    }
  });

  it("skips broken points and ignores waypoints", () => {
    const gpx =
      '<gpx><wpt lat="9" lon="9"/><trk><trkseg><trkpt lat="x" lon="1"/><trkpt lat="95" lon="1"/></trkseg></trk></gpx>';
    expect(parseTracks(gpx)).toEqual([]);
  });
});
