import { expect, test } from "@playwright/test";

/**
 * Road shields as MapLibre places them: the shields of one road sit side by side and must not
 * hide each other in collision detection (the unit tests in basemap.test.ts only evaluate the
 * expressions, not the collision boxes).
 */

test.skip(Boolean(process.env.OWM_BASE_URL), "needs window.__owmMap of the dev build");

type Layer = { id: string; source?: string; "source-layer"?: string };
type DevMap = {
  loaded: () => boolean;
  getStyle: () => { layers: Layer[] };
  jumpTo: (o: { center: [number, number]; zoom: number }) => void;
  addSource: (id: string, source: unknown) => void;
  addLayer: (layer: Layer) => void;
  once: (event: string, listener: () => void) => void;
  triggerRepaint: () => void;
  queryRenderedFeatures: (o: { layers: string[] }) => {
    layer: { id: string };
    properties: { ref: string };
  }[];
};

test("every shield of a road with two or three numbers is drawn", async ({ page }) => {
  // countryside south of Geisingen (Pfronstetten): few labels of its own
  await page.goto("/#map=16/48.3/9.37");
  await page.waitForFunction(
    () => (window as unknown as { __owmMap?: DevMap }).__owmMap?.loaded(),
    undefined,
    { timeout: 30_000 },
  );
  const placed = await page.evaluate(async () => {
    const map = (window as unknown as { __owmMap: DevMap }).__owmMap;
    map.jumpTo({ center: [9.37, 48.3], zoom: 16 });
    const roads: [string, string][] = [
      // (an E number would be hidden at this zoom: E numbers give way from zoom 11)
      ["motorway", "A 8;B 312"],
      ["primary", "B 1;B 312"],
      ["primary", "B 1;B 27;B 312"],
      ["primary", "B 312;B 1;B 27"],
    ];
    map.addSource("shield-fixture", {
      type: "geojson",
      data: {
        type: "FeatureCollection",
        features: roads.map(([detail, ref], i) => ({
          type: "Feature",
          properties: { kind: "major_road", kind_detail: detail, ref },
          geometry: {
            type: "LineString",
            coordinates: [
              [9.364, 48.3022 - i * 0.0015],
              [9.376, 48.3022 - i * 0.0015],
            ],
          },
        })),
      },
    });
    // the real German shield layers, on top of everything (placed first)
    const ids: string[] = [];
    for (const layer of map.getStyle().layers.filter((l) => l.id.startsWith("roads_shields_de"))) {
      const { "source-layer": _, ...copy } = layer;
      const id = `fixture_${layer.id}`;
      map.addLayer({ ...copy, id, source: "shield-fixture" });
      ids.push(id);
    }
    await new Promise<void>((resolve) => {
      map.once("idle", resolve);
      map.triggerRepaint();
    });
    // the slots drawn per road (a line cut into tiles gets a group per piece)
    const slots: Record<string, Set<string>> = {};
    for (const f of map.queryRenderedFeatures({ layers: ids })) {
      const set = slots[f.properties.ref] ?? new Set<string>();
      slots[f.properties.ref] = set.add(f.layer.id);
    }
    return Object.fromEntries(Object.entries(slots).map(([ref, s]) => [ref, s.size]));
  });
  expect(placed).toEqual({
    "A 8;B 312": 2,
    "B 1;B 312": 2,
    "B 1;B 27;B 312": 3,
    "B 312;B 1;B 27": 3,
  });
});
