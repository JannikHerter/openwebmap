import { createExpression } from "@maplibre/maplibre-gl-style-spec";

/** A road line in the zoom 12 tile of its first point, as MapLibre loads it (extent 8192). */
export function tileLine(line: [number, number][]) {
  const n = 2 ** 12;
  const world = ([lon, lat]: [number, number]) => {
    const r = (lat * Math.PI) / 180;
    return [
      ((lon + 180) / 360) * n,
      ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n,
    ];
  };
  const [x0, y0] = world(line[0] as [number, number]).map(Math.floor) as [number, number];
  const geometry = [
    line.map((p) => {
      const [x, y] = world(p) as [number, number];
      return { x: (x - x0) * 8192, y: (y - y0) * 8192 };
    }),
  ];
  return { geometry, tile: { z: 12, x: x0, y: y0 } };
}

/** A filter (MapLibre's own `within` among others) for a road line, in the zoom 12 tile of its first point. */
export function lineMatches(filter: unknown, line: [number, number][]): boolean {
  const { geometry, tile } = tileLine(line);
  const parsed = createExpression(filter, "filter");
  if (parsed.result !== "success") throw new Error("filter");
  const feature = { type: "LineString", geometry, properties: {} } as never;
  return Boolean(parsed.value.evaluate({ zoom: 12 } as never, feature, {}, tile as never));
}
