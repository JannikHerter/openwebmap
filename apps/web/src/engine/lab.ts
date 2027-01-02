import "maplibre-gl/dist/maplibre-gl.css";
import { decodePolyline } from "@openwebmap/shared/polyline";
import type { GeoJSONSource } from "maplibre-gl";
import { type BikeType, costingOptions, DEFAULT_ROUTE_OPTIONS } from "../directions/valhalla.ts";
import { loadGl } from "../map/gl.ts";
import { pmtilesTile } from "../map/pmtiles.ts";
import { buildStyle, LABELS_START_LAYER } from "../map/style.ts";
import { type Cost, EngineHost } from "./host.ts";
import { readRange } from "./read.ts";

/**
 * Development only (engine-lab.html): a route the browser computes from static files, next to the
 * server's. Tap the map for the start, again for the destination. With ?times=lon,lat the driving
 * times to 100 places in view instead, from a pin that can be dragged. ?vehicle=bike-city asks
 * for a city bike's (or -road, -mountain, -electric), foot and foot-wheelchair for a walker's.
 * With ?live routes by car use live.car.pack as if it had just been made. The files come from
 * /tiles/ (OWM_TILES=<folder> pnpm dev:web), the module next to them as route.wasm.
 */

type Point = [number, number];

interface Pack {
  url: string;
  len: number;
  root: number;
}

interface Answer {
  release: string;
  route: { time: number; length: number; cost: number; line: string } | null;
  work: { roads: number; blocks: number; states: number };
  error?: string;
}

interface Result {
  time: number;
  length: number;
  line: Point[];
  /** until the answer was there, and computing only */
  wait: number;
  compute?: number;
  cost?: Cost;
}

const params = new URLSearchParams(location.search);
const base = params.get("files") ?? "/tiles/";
const vehicle = params.get("vehicle") ?? "car";
const panel = document.getElementById("panel") as HTMLElement;

/** Milliseconds the engine waited for ranges in the current question. */
let loading: { from: number; to: number }[] = [];

/** When what is known about closed roads and speeds was known. */
let now: number | undefined;

async function openEngine(): Promise<{ engine: EngineHost; box: number[] }> {
  const manifest = await (await fetch(`${base}manifest.json`)).json();
  const module = await WebAssembly.compile(
    await (await fetch(`${base}route.wasm?${params.get("wasm") ?? ""}`)).arrayBuffer(),
  );
  const engine = await EngineHost.load(module, async (...args) => {
    const from = performance.now();
    const bytes = await readRange(...args);
    loading.push({ from, to: performance.now() });
    return bytes;
  });
  for (const name of ["graph", `hierarchy.${vehicle}`]) {
    const pack = manifest[name] as Pack;
    engine.dataset(name, [{ ...pack, url: base + pack.url }]);
  }
  if (params.has("live")) {
    const file = await (await fetch(`${base}live.car.pack`)).arrayBuffer();
    const { answer } = await engine.ask("route.live", new Uint8Array(file));
    now = Number(new TextDecoder().decode(answer)) || undefined;
  }
  return { engine, box: manifest.box };
}

/** How long at least one range was on its way. */
function waited(): number {
  let sum = 0;
  let end = 0;
  for (const { from, to } of loading.toSorted((a, b) => a.from - b.from)) {
    sum += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return sum;
}

async function here(engine: EngineHost, from: Point, to: Point): Promise<Result | undefined> {
  loading = [];
  const start = performance.now();
  const question = new TextEncoder().encode(JSON.stringify({ vehicle, from, to, now }));
  const { answer, cost } = await engine.ask("route", question);
  const wait = performance.now() - start;
  const a = JSON.parse(new TextDecoder().decode(answer)) as Answer;
  if (a.error) throw new Error(a.error);
  if (!a.route) return undefined;
  const line = decodePolyline(a.route.line, 6) as Point[];
  return { ...a.route, line, wait, compute: wait - waited(), cost };
}

/** Minutes to many places, null where there is no way. */
async function minutes(engine: EngineHost, from: Point, to: Point[]) {
  loading = [];
  const start = performance.now();
  const question = new TextEncoder().encode(JSON.stringify({ vehicle, from, to: to.flat(), now }));
  const { answer, cost } = await engine.ask("route", question);
  const wait = performance.now() - start;
  const a = JSON.parse(new TextDecoder().decode(answer)) as {
    times: ({ time: number } | null)[];
    error?: string;
  };
  if (a.error) throw new Error(a.error);
  return { times: a.times.map((t) => t && t.time / 60), wait, compute: wait - waited(), cost };
}

async function server(from: Point, to: Point): Promise<Result | undefined> {
  const start = performance.now();
  const [mode, kind] = vehicle.split("-");
  const bikeType = (kind === "electric" ? "ebike" : (kind ?? "city")) as BikeType;
  const options = { ...DEFAULT_ROUTE_OPTIONS, bikeType, wheelchair: kind === "wheelchair" };
  const costing = mode === "bike" ? "bicycle" : mode === "foot" ? "pedestrian" : "auto";
  const response = await fetch("/api/route/route", {
    method: "POST",
    body: JSON.stringify({
      locations: [from, to].map(([lon, lat]) => ({ lon, lat })),
      costing,
      // as the apps ask: with a time Valhalla searches by other rules
      date_time: costing === "auto" ? { type: 0 } : undefined,
      costing_options:
        costing === "auto"
          ? // as the files here
            {
              auto: {
                speed_types: ["freeflow", "constrained", ...(now === undefined ? [] : ["current"])],
              },
            }
          : costingOptions(costing, options, false),
      directions_type: "none",
    }),
  });
  if (!response.ok) return undefined;
  const { trip } = await response.json();
  const { time, length } = trip.summary;
  const line = decodePolyline(trip.legs[0].shape, 6) as Point[];
  return { time, length: length * 1000, line, wait: performance.now() - start };
}

function show(a: Result | undefined, b: Result | undefined) {
  const row = (name: string, of: (r: Result) => string | undefined) => {
    const tr = document.createElement("tr");
    for (const text of [name, a && of(a), b && of(b)]) {
      const td = document.createElement("td");
      td.textContent = text ?? "–";
      tr.append(td);
    }
    return tr;
  };
  const head = document.createElement("tr");
  for (const [text, name] of [
    ["", ""],
    ["on this device", "here"],
    ["server", "server"],
  ] as const) {
    const td = document.createElement("td");
    td.textContent = text;
    td.className = name;
    head.append(td);
  }
  const table = document.createElement("table");
  table.append(
    head,
    row(
      "Travel time",
      (r) => `${Math.floor(r.time / 60)}:${String(Math.round(r.time % 60)).padStart(2, "0")} min`,
    ),
    row("Distance", (r) => `${(r.length / 1000).toFixed(1)} km`),
    row("Answer after", (r) => `${Math.round(r.wait)} ms`),
    row("… of it computing", (r) =>
      r.compute === undefined ? undefined : `${Math.round(r.compute)} ms`,
    ),
    row("Loaded", (r) => r.cost && `${Math.round(r.cost.bytes / 1024)} KB`),
    row("Round trips", (r) => r.cost && String(r.cost.roundTrips)),
  );
  panel.replaceChildren(table, note("Tap the map for another start."));
}

function note(text: string) {
  const p = document.createElement("p");
  p.textContent = text;
  return p;
}

const line = (points: Point[]) =>
  ({
    type: "Feature",
    properties: {},
    geometry: { type: "LineString", coordinates: points },
  }) as const;

panel.append(note("Loading the engine …"));
const [gl, { engine, box }] = await Promise.all([loadGl(), openEngine()]);
gl.addProtocol("pmtiles", pmtilesTile);
const [west = 0, south = 0, east = 0, north = 0] = box;
const map = new gl.Map({
  container: "map",
  style: buildStyle({ dark: false, base: "map", terrain: false, tilted: false }),
  bounds: [west, south, east, north],
});
await map.once("load");
for (const [id, color, width] of [
  ["server", "#f97316", 9],
  ["here", "#2563eb", 4],
] as const) {
  map.addSource(id, { type: "geojson", data: line([]) });
  map.addLayer(
    {
      id,
      type: "line",
      source: id,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": color, "line-width": width },
    },
    LABELS_START_LAYER,
  );
}

/** The times to a grid of places in view, again whenever the pin moves. */
async function times(from: Point) {
  map.jumpTo({ center: from, zoom: 10.5 });
  const b = map.getBounds();
  const at = (a: number, z: number, i: number) => a + ((z - a) * (i + 0.5)) / 10;
  const places = Array.from(
    { length: 100 },
    (_, i): Point => [
      at(b.getWest(), b.getEast(), i % 10),
      at(b.getSouth(), b.getNorth(), Math.floor(i / 10)),
    ],
  );
  map.addSource("times", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: "times",
    type: "circle",
    source: "times",
    paint: {
      "circle-radius": 17,
      "circle-stroke-color": "#fff",
      "circle-stroke-width": 2,
      "circle-color": [
        ...["interpolate", ["linear"], ["get", "minutes"]],
        ...[0, "#15803d", 15, "#65a30d", 30, "#d97706", 45, "#dc2626", 60, "#7f1d1d"],
      ] as unknown as string,
    },
  });
  map.addLayer({
    id: "minutes",
    type: "symbol",
    source: "times",
    layout: {
      "text-field": ["to-string", ["round", ["get", "minutes"]]],
      "text-font": ["Noto Sans Medium"],
      "text-allow-overlap": true,
    },
    paint: { "text-color": "#fff" },
  });
  const pin = new gl.Marker({ draggable: true }).setLngLat(from).addTo(map);
  let busy = false;
  let moved = false;
  const ask = async () => {
    moved = true;
    if (busy) return;
    busy = true;
    while (moved) {
      moved = false;
      const { lng, lat } = pin.getLngLat();
      const r = await minutes(engine, [lng, lat], places);
      const features = places.flatMap((coordinates, i) => {
        const minutes = r.times[i];
        const geometry = { type: "Point", coordinates } as const;
        return minutes == null
          ? []
          : [{ type: "Feature", properties: { minutes }, geometry } as const];
      });
      map.getSource<GeoJSONSource>("times")?.setData({ type: "FeatureCollection", features });
      const kb = Math.round((r.cost?.bytes ?? 0) / 1024);
      panel.replaceChildren(
        note(`${features.length} driving times in minutes, computed on this device.`),
        note(
          `${Math.round(r.wait)} ms, ${Math.round(r.compute)} ms of it computing, ${kb} KB loaded.`,
        ),
        note("Drag the pin."),
      );
    }
    busy = false;
  };
  pin.on("drag", ask);
  await ask();
  document.body.dataset.route = "done";
  Object.assign(window, { pin, minutes: (p: Point) => minutes(engine, p, places) });
}

const ends = [new gl.Marker({ color: "#16a34a" }), new gl.Marker({ color: "#dc2626" })] as const;

async function route(from: Point, to: Point) {
  ends[0].setLngLat(from).addTo(map);
  ends[1].setLngLat(to).addTo(map);
  panel.replaceChildren(note("Searching …"));
  // one after the other: they would share the line and this device's cores
  const a = await here(engine, from, to);
  const b = await server(from, to);
  for (const [id, r] of [
    ["here", a],
    ["server", b],
  ] as const)
    map.getSource<GeoJSONSource>(id)?.setData(line(r?.line ?? []));
  show(a, b);
  document.body.dataset.route = "done";
  return a;
}

let first: Point | undefined;
map.on("click", ({ lngLat }) => {
  if (params.has("times")) return;
  const p: Point = [lngLat.lng, lngLat.lat];
  if (first) {
    void route(first, p);
    first = undefined;
  } else {
    first = p;
    ends[0].setLngLat(p).addTo(map);
    ends[1].remove();
    panel.replaceChildren(note("Tap the destination."));
  }
});
panel.replaceChildren(note("Tap the map for the start."));

// ?route=6.13,49.61;5.98,49.50
const asked = params
  .get("route")
  ?.split(";")
  .map((p) => p.split(",").map(Number) as Point);
if (asked?.[0] && asked[1]) {
  const [from, to] = asked;
  const found = await route(from, to);
  const all = [from, to, ...(found?.line ?? [])];
  const lons = all.map(([lon]) => lon);
  const lats = all.map(([, lat]) => lat);
  const southWest: Point = [Math.min(...lons), Math.min(...lats)];
  const northEast: Point = [Math.max(...lons), Math.max(...lats)];
  // beside the panel
  const left = Math.min(panel.offsetWidth + 60, window.innerWidth / 2);
  map.fitBounds([southWest, northEast], {
    padding: { top: 60, right: 60, bottom: 60, left },
    animate: false,
  });
}
// ?times=4.35,50.85
const center = params.get("times")?.split(",").map(Number) as Point | undefined;
if (center) await times(center);
Object.assign(window, { ask: (from: Point, to: Point) => here(engine, from, to) });
