// The same renderer and DEM as apps/web/src/map/style.ts. TerrainClient serves
// every URL locally, including TileJSON and z/x/y tiles of each PMTiles archive.
window.addEventListener("message", ({ data, ports: [port] }) => {
  openMap(data, port).catch(() => port.postMessage("failed"));
}, { once: true });

async function openMap(start, port) {
  const { Map } = await import("./maplibre-gl.mjs");
  // The camera, then the served region: it can grow without an app release.
  const [lng, lat, zoom, bearing, pitch, w, s, e, n] = start.split(",").map(Number);
  const style = await (await fetch("/style.json")).json();
  for (const source of Object.values(style.sources)) {
    if (source.url?.startsWith("pmtiles://")) source.url = source.url.slice("pmtiles://".length);
  }
  style.sources["owm-terrain"] = { ...style.sources["owm-dem"] };
  style.terrain = { source: "owm-terrain", exaggeration: 1.3 };
  style.layers.find((layer) => layer.id === "owm-buildings-3d").layout.visibility = "visible";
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
    // Like phoneCameraBounds on the web. It holds the whole screen, not just its centre: the
    // region's own size on every side leaves that room at its edges, zoomed out too.
    maxBounds: [
      [Math.min(-20, w - (e - w)), Math.max(-85, Math.min(25, s - (n - s)))],
      [Math.max(35, e + (e - w)), Math.min(85, Math.max(70, n + (n - s)))],
    ],
    pixelRatio: Math.min(devicePixelRatio, 2),
    attributionControl: false,
    validateStyle: false,
  });
  // The settled camera for photo credits and the return to the native map.
  function report() {
    const { lng, lat } = map.getCenter();
    const bounds = map.getBounds();
    // Like syncBackdrop on the web: only download the world tiles beyond the regional map.
    const show = bounds.getWest() < w || bounds.getEast() > e ||
      bounds.getSouth() < s || bounds.getNorth() > n;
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
    port.postMessage("moved");
    map.zoomTo(map.getZoom() + Number(data));
  };
}
