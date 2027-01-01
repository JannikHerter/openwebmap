// The same renderer and DEM as apps/web/src/map/style.ts. TerrainClient serves
// every URL locally, including TileJSON and z/x/y tiles of each PMTiles archive.
window.addEventListener("message", ({ data, ports: [port] }) => {
  openMap(data, port).catch(() => port.postMessage("failed"));
}, { once: true });

async function openMap(start, port) {
  const { Map, owmBuildings } = await import("./maplibre-gl.mjs");
  // The camera, then the boxes of the served region: it can grow without an app release.
  const [lng, lat, zoom, bearing, pitch, ...sides] = start.split(",").map(Number);
  const boxes = Array.from({ length: sides.length / 4 }, (_, i) => sides.slice(4 * i, 4 * i + 4));
  const [w, s, e, n] = boxes[0]; // the others are islands far from it
  const all = (i) => boxes.map((box) => box[i]);
  const style = await (await fetch("/style.json")).json();
  for (const source of Object.values(style.sources)) {
    if (source.url?.startsWith("pmtiles://")) source.url = source.url.slice("pmtiles://".length);
  }
  style.sources["owm-terrain"] = { ...style.sources["owm-dem"] };
  style.terrain = { source: "owm-terrain", exaggeration: 1.3 };
  const detailed = style.layers.some((l) => l.id === "owm-canopy");
  const buildings = style.layers.find((l) => l.id === "owm-buildings-3d");
  buildings.layout.visibility = "visible";
  const ground = style.layers.find((l) => l.id === "owm-ground");
  const above = style.layers[style.layers.indexOf(ground) + 1]?.id;
  if (detailed) {
    style.state = { owmTerrain: { default: true } };
    style.layers = style.layers.filter((l) => l !== ground && !["buildings", "water_stream", "water_river"].includes(l.id));
    for (const layer of style.layers) {
      if (["owm-canopy", "owm-shadow", "owm-transport-3d", "owm-water_stream", "owm-water_river", "owm-shore"].includes(layer.id)) layer.layout.visibility = "visible";
    }
  }
  const backdrop = style.layers.filter((layer) => layer.id.startsWith("backdrop-"));
  let outside = false;

  const map = new Map({
    container: "map",
    style,
    center: [lng, lat],
    zoom, bearing, pitch,
    maxPitch: 70,
    minZoom: 3,
    maxZoom: 19.5,
    // Split vector tiles through z17 so roofs and gardens can sample their photo.
    zoomLevelsToOverscale: 2.5,
    // Like phoneCameraBounds on the web. It holds the whole screen, not just its centre: the
    // region's own size on every side leaves that room at its edges, zoomed out too.
    maxBounds: [
      [Math.min(-20, w - (e - w), ...all(0)), Math.max(-85, Math.min(25, s - (n - s), ...all(1)))],
      [Math.max(35, e + (e - w), ...all(2)), Math.min(85, Math.max(70, n + (n - s), ...all(3)))],
    ],
    pixelRatio: Math.min(devicePixelRatio, 2),
    attributionControl: false,
    validateStyle: false,
  });
  owmBuildings.trackBuildingParts(map, () => {
    if (detailed && map.getZoom() >= 15 && map.getLayer("pois_extra")) {
      owmBuildings.extraChurches(map, map.queryRenderedFeatures({ layers: ["pois_extra"] }));
    }
  });
  // The settled camera for photo credits and the return to the native map.
  function report() {
    const { lng, lat } = map.getCenter();
    const bounds = map.getBounds();
    // Like syncBackdrop on the web: only download the world tiles beyond the regional map.
    const show = !boxes.some(([w, s, e, n]) => bounds.getWest() >= w && bounds.getEast() <= e &&
      bounds.getSouth() >= s && bounds.getNorth() <= n);
    if (outside !== show) {
      outside = show;
      for (const layer of backdrop) map.setLayoutProperty(layer.id, "visibility", show ? "visible" : "none");
    }
    port.postMessage([lng, lat, map.getZoom(), map.getBearing(), map.getPitch(),
      bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()].join(","));
  }
  // Start the controls and credits on the first decoded terrain tile. Waiting for
  // every aerial photo can take much longer, especially when the user keeps panning.
  let ready = false;
  map.on("sourcedata", (event) => {
    if (ready || event.sourceId !== "owm-terrain" || !event.tile?.dem) return;
    ready = true;
    report();
    map.on("moveend", report);
    map.on("resize", report);
  });
  map.on("load", () => {
    if (!ready) port.postMessage("failed");
    else report();
  });
  map.on("movestart", (event) => {
    if (event.originalEvent) port.postMessage("moved");
  });
  map.on("webglcontextlost", () => port.postMessage("failed"));
  port.onmessage = ({ data }) => {
    if (data === "ground" || data === "vector") {
      if (!ground) return;
      if (data === "ground" && !map.getLayer(ground.id)) map.addLayer({ ...ground, layout: {} }, above);
      if (data === "vector" && map.getLayer(ground.id)) map.removeLayer(ground.id);
      return;
    }
    port.postMessage("moved");
    map.zoomTo(map.getZoom() + Number(data));
  };
}
