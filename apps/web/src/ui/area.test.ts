import { describe, expect, it } from "vitest";
import {
  areaName,
  flowAt,
  forecastPoint,
  nameLevel,
  namePoint,
  nearby,
  reportCounts,
  summaryBBox,
  summaryCenter,
  summaryCovers,
  trafficLevel,
  warningsPoint,
} from "./area.ts";

describe("area card requests", () => {
  it("names the state zoomed out, the town from zoom 10, its district from 13", () => {
    expect(nameLevel(9.5)).toBe("state");
    expect(nameLevel(10)).toBe("city");
    expect(nameLevel(12.9)).toBe("city");
    expect(nameLevel(15)).toBe("district");
  });

  it("asks for a town's name once while panning within a 2 km cell", () => {
    const a = namePoint([9.4737, 48.1547], 12);
    const b = namePoint([9.478, 48.151], 12.5);
    expect(a).toEqual(b);
    expect(a.point).toEqual([9.48, 48.16]);
    // a district cell is finer, and keyed apart from the town's
    expect(namePoint([9.4737, 48.1547], 14).key).not.toBe(a.key);
  });

  it("shares one forecast request over ~1 km in a town (~10 km for a state), warnings ~100 m", () => {
    expect(forecastPoint([9.4737, 48.1547], 12)).toEqual(forecastPoint([9.471, 48.152], 12));
    expect(forecastPoint([9.4737, 48.1547], 12)).toEqual([9.47, 48.15]);
    // a slope 5 km off the town is another request (its height picks the station)
    expect(forecastPoint([9.4737, 48.1547], 12)).not.toEqual(forecastPoint([9.52, 48.18], 12));
    expect(forecastPoint([9.4737, 48.1547], 9)).toEqual(forecastPoint([9.52, 48.18], 9));
    expect(warningsPoint([9.47372, 48.15468])).toEqual([9.474, 48.155]);
    // a warning's edge 1 km off the centre: the old 0.02° grid looked on its other side
    expect(warningsPoint([9.4737, 48.1547])).not.toEqual(warningsPoint([9.4737, 48.1647]));
  });

  it("lets the last answer stand in around a town, not in the next one", () => {
    const hamburg: [number, number] = [9.9937, 53.5503];
    // a pan across the town (10 km), at any zoom that names a town or district
    expect(nearby(hamburg, [10.14, 53.5503], 12)).toBe(true);
    expect(nearby(hamburg, [9.9937, 53.47], 16)).toBe(true);
    // Lübeck (60 km) and Schwerin (95 km)
    expect(nearby(hamburg, [10.6866, 53.8655], 12)).toBe(false);
    expect(nearby(hamburg, [11.4012, 53.6355], 12)).toBe(false);
    // zoomed out to the state's name: a pan of a third of that view, but not Schwerin
    expect(nearby(hamburg, [10.6866, 53.8655], 9)).toBe(true);
    expect(nearby(hamburg, [11.4012, 53.6355], 9)).toBe(false);
  });

  it("counts traffic in the view on a grid finer than the traffic layer's", () => {
    const view: [number, number, number, number] = [9.4, 48.1, 9.55, 48.2];
    const bbox = summaryBBox(view, 12);
    expect(bbox[0]).toBeLessThanOrEqual(view[0]);
    expect(bbox[2]).toBeGreaterThanOrEqual(view[2]);
    // at most a grid cell (720 / 2^14 ≈ 0.044°) more on each side
    expect(view[0] - bbox[0]).toBeLessThan(0.045);
    expect(bbox[3] - view[3]).toBeLessThan(0.045);
    // a small pan stays on the same request
    expect(summaryBBox([9.401, 48.101, 9.551, 48.201], 12)).toEqual(bbox);
  });

  it("sends the view's centre on a grid half as coarse", () => {
    // a panel over the left of the map: the centre is right of the bbox's middle
    expect(summaryCenter([9.512, 48.157], 12)).toEqual(summaryCenter([9.515, 48.16], 12));
    const [lon, lat] = summaryCenter([9.512, 48.157], 12);
    // at most half a cell (720 / 2^15 ≈ 0.022°) off
    expect(Math.abs(lon - 9.512)).toBeLessThanOrEqual(0.011);
    expect(Math.abs(lat - 48.157)).toBeLessThanOrEqual(0.011);
    expect(summaryCenter([9.512, 48.157], 12)).not.toEqual(summaryCenter([9.54, 48.157], 12));
  });

  it("keeps a bbox at the highest zoom (finer cells would round to nothing)", () => {
    const [w, s, e, n] = summaryBBox([4.90018, 51.99995, 4.9002, 52.00005], 22);
    expect(e).toBeGreaterThan(w);
    expect(n).toBeGreaterThan(s);
    // and close to the view: a street at zoom 18 doesn't count reports a kilometre away
    const [w2, , e2] = summaryBBox([4.9, 52.37, 4.901, 52.3705], 18);
    expect((e2 - w2) * 68_000).toBeLessThan(250);
  });

  it("counts at most 3° × 3° around the centre (a tilted view reaches the horizon)", () => {
    const [w, s, e, n] = summaryBBox([4, 49, 13, 56], 9, [7, 50.5]);
    expect(w).toBeLessThanOrEqual(5.5);
    expect(e).toBeGreaterThanOrEqual(8.5);
    expect(s).toBeLessThanOrEqual(49.5);
    expect(n).toBeGreaterThanOrEqual(52);
    // what the server takes (MAX_SUMMARY_AREA)
    expect((e - w) * (n - s)).toBeLessThanOrEqual(16);
  });

  it("keeps the last counts for a pan or a zoom step, not for another place", () => {
    // Hamburg at zoom 12, and the views that come after it
    const view: [number, number, number, number] = [9.85, 53.47, 10.14, 53.63];
    const counted = { bbox: summaryBBox(view, 12), zoom: 12 };
    const next = (center: [number, number], zoom: number) => {
      const w = 0.29 * 2 ** (12 - zoom);
      const h = 0.16 * 2 ** (12 - zoom);
      const bounds: [number, number, number, number] = [
        center[0] - w / 2,
        center[1] - h / 2,
        center[0] + w / 2,
        center[1] + h / 2,
      ];
      return summaryCovers(counted, summaryBBox(bounds, zoom, center), center, zoom);
    };
    // a pan by a third of the view, one zoom step in or out
    expect(next([10.09, 53.5503], 12)).toBe(true);
    expect(next([9.9937, 53.5503], 13)).toBe(true);
    expect(next([9.9937, 53.5503], 11)).toBe(true);
    // Schwerin, 95 km east: Hamburg's jams don't stand under its name
    expect(next([11.4012, 53.6355], 12)).toBe(false);
    // a district picked out of the town, or the state around it: other counts
    expect(next([9.9937, 53.5503], 15)).toBe(false);
    expect(next([9.9937, 53.5503], 9)).toBe(false);
    // Schwerin out of a view of the whole north (3° around Hamburg)
    const north = { bbox: summaryBBox([7, 52, 13, 55], 9, [9.9937, 53.5503]), zoom: 9 };
    const schwerin = summaryBBox([11.26, 53.56, 11.55, 53.72], 12);
    expect(summaryCovers(north, schwerin, [11.4012, 53.6355], 12)).toBe(false);
  });

  it("keeps a view's own counts however far the zoom moved within the same box", () => {
    // on a street the boxes stop shrinking (grid zoom 20): zoom 19 and 21 can share one, and
    // with it the request, so no new answer would ever come
    const center: [number, number] = [9.99371, 53.55031];
    const at = (zoom: number) => {
      const half = 0.0001 * 2 ** (20 - zoom);
      return summaryBBox(
        [center[0] - half, center[1] - half, center[0] + half, center[1] + half],
        zoom,
        center,
      );
    };
    expect(at(21)).toEqual(at(19));
    expect(summaryCovers({ bbox: at(19), zoom: 19 }, at(21), center, 21)).toBe(true);
  });
});

describe("areaName", () => {
  const riedlingen = {
    name: "Am Friedhof",
    type: "street",
    city: "Riedlingen",
    district: "Riedlingen",
    county: "Landkreis Biberach",
    state: "Baden-Württemberg",
  };
  it("shows the town, the district only when it differs, and the state zoomed out", () => {
    expect(areaName(riedlingen, "city")).toBe("Riedlingen");
    expect(areaName(riedlingen, "district")).toBe("Riedlingen");
    expect(areaName(riedlingen, "state")).toBe("Baden-Württemberg");
    const berlin = { type: "house", city: "Berlin", district: "Kreuzberg" };
    expect(areaName(berlin, "district")).toBe("Kreuzberg, Berlin");
    expect(areaName(berlin, "city")).toBe("Berlin");
  });
  it("shows the Latin spelling beside a name in other letters", () => {
    const tbilisi = { city: "Tiflis", district: "მთაწმინდის რაიონი", countrycode: "GE" };
    expect(areaName(tbilisi, "district")).toBe("მთაწმინდის რაიონი (Mtatsmindis Raioni), Tiflis");
    expect(areaName({ city: "Ниш", countrycode: "RS" }, "city")).toBe("Ниш (Niš)");
  });
  it("names a village by its own place node, never by a street or shop", () => {
    expect(areaName({ name: "Hausen", type: "city", county: "Kreis X" }, "city")).toBe("Hausen");
    expect(areaName({ name: "Bakery", type: "house", county: "Kreis X" }, "city")).toBe("Kreis X");
    expect(areaName({ name: "Bakery", type: "house" }, "city")).toBeUndefined();
  });
});

describe("flowAt", () => {
  const flow = { segments: 40, moderate: 2, slow: 1, jam: 0, closed: 0 };
  const dutch = { flowAtCenter: { nl: flow } };
  it("keeps the measured flow in the Netherlands, not across the border", () => {
    expect(flowAt(dutch, "NL")).toBe(flow); // Utrecht
    // Aachen and Kleve with Dutch motorways in view: their own roads aren't measured
    expect(flowAt(dutch, "DE").segments).toBe(0);
    expect(flowAt(dutch).segments).toBe(0);
  });
  it("counts what the place's own country measures: Hamburg, Flanders, Luxembourg", () => {
    expect(flowAt({ flowAtCenter: { de: flow } }, "DE")).toBe(flow);
    expect(flowAt({ flowAtCenter: { be: flow } }, "BE")).toBe(flow); // Antwerp
    expect(flowAt({ flowAtCenter: { lu: flow } }, "LU")).toBe(flow);
    // Maastricht with Flanders' roads next to its own: only its own
    const flemish = { segments: 300, moderate: 20, slow: 9, jam: 1, closed: 0 };
    expect(flowAt({ flowAtCenter: { nl: flow, be: flemish } }, "NL")).toBe(flow);
  });
  it("not where nothing is measured at the centre of the view", () => {
    // Munich; Liège with Flanders' motorways at the edge of the view
    expect(flowAt({ flowAtCenter: {} }, "DE").segments).toBe(0);
    expect(flowAt({ flowAtCenter: {} }, "BE").segments).toBe(0);
    // a traffic service that doesn't send it yet
    expect(flowAt({} as Parameters<typeof flowAt>[0], "NL").segments).toBe(0);
  });
});

describe("trafficLevel", () => {
  const flow = (segments: number, slow: number, jam = 0, closed = 0) => ({
    segments,
    moderate: 0,
    slow,
    jam,
    closed,
  });
  it("goes by the share of slow and jammed measured roads", () => {
    expect(trafficLevel(flow(8490, 80, 2))).toBe("light");
    expect(trafficLevel(flow(100, 6, 2))).toBe("moderate");
    expect(trafficLevel(flow(100, 10, 5))).toBe("heavy");
    // one slow road among a few measured ones isn't the whole area
    expect(trafficLevel(flow(6, 1))).toBe("light");
    expect(trafficLevel(flow(6, 2))).toBe("heavy");
    // measured closed roads are congestion, not free flow
    expect(trafficLevel(flow(100, 0, 0, 15))).toBe("heavy");
  });
  it("says nothing without measurements (Germany, Belgium, Luxembourg)", () => {
    expect(trafficLevel(flow(0, 0))).toBeUndefined();
    expect(trafficLevel(flow(3, 3))).toBeUndefined();
  });
});

describe("reportCounts", () => {
  it("lists what is reported, singular and plural", () => {
    expect(reportCounts({ jams: 2, accidents: 0, closures: 1 })).toBe("2 jams · 1 closure");
    expect(reportCounts({ jams: 0, accidents: 1, closures: 0 })).toBe("1 accident");
    expect(reportCounts({ jams: 0, accidents: 0, closures: 0 })).toBe("");
  });
});
