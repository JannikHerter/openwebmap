import { type Bucket, estimate, type Feature, type Outline, type Point } from "./maplibre-roofs.ts";
import { cover, kiosk, stairwell } from "./maplibre-shelters.ts";
import { inside, type Sites, unit } from "./maplibre-sites.ts";
import {
  cutEdge,
  type Frame,
  frame,
  mesh,
  pointAt,
  section,
  sourceEdge,
} from "./maplibre-structures.ts";
import { platformLevel, viaducts } from "./maplibre-viaducts.ts";

type Tile = Point & { z: number };

export interface Track {
  x: number;
  y: number;
  dx: number;
  dy: number;
  length: number;
  tunnel: boolean;
  bridge: boolean;
}

// A long, diagonal platform can have a bounding box covering an entire
// station. Index the tracks once in 16 m cells. Allow for both the 4.5 m
// perpendicular search distance and 1 m past the end of a segment.
function rails(lines: Sites["tracks"], metres: number) {
  const grid = new Map<number, Track[]>();
  if (!lines) return grid;
  const cell = 16 / metres,
    pad = 5 / metres;
  for (const { ring, factor, tunnel, bridge } of lines) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1] as Point,
        b = ring[i] as Point;
      const x = a.x * factor,
        y = a.y * factor;
      const dx = (b.x - a.x) * factor,
        dy = (b.y - a.y) * factor;
      const length = Math.sqrt(dx * dx + dy * dy);
      if (!length) continue;
      const track = { x, y, dx: dx / length, dy: dy / length, length, tunnel, bridge };
      const first = Math.floor((Math.min(y, y + dy) - pad) / cell);
      const last = Math.floor((Math.max(y, y + dy) + pad) / cell);
      for (let row = first; row <= last; row++) {
        const u = dy ? Math.max(0, Math.min(1, (row * cell - pad - y) / dy)) : 0;
        const v = dy ? Math.max(0, Math.min(1, ((row + 1) * cell + pad - y) / dy)) : 1;
        const left = Math.floor((x + Math.min(u * dx, v * dx) - pad) / cell);
        const right = Math.floor((x + Math.max(u * dx, v * dx) + pad) / cell);
        for (let col = left; col <= right; col++) {
          const key = row * 128 + col;
          const list = grid.get(key);
          if (list) list.push(track);
          else grid.set(key, [track]);
        }
      }
    }
  }
  return grid;
}

/** Find parallel rails just outside the long edges of a platform. Sharing
 * an edge with a second platform doesn't warrant a safety strip. An island
 * alongside tunnel tracks belongs underground, even at a surface station. */
function neighbour(a: Point, b: Point, factor: number, grid: Map<number, Track[]>, metres: number) {
  const x = b.x - a.x,
    y = b.y - a.y,
    d = Math.sqrt(x * x + y * y);
  if (!d) return;
  const px = (a.x + b.x) * 0.5 * factor,
    py = (a.y + b.y) * 0.5 * factor;
  const tracks = grid.get(Math.floor((py * metres) / 16) * 128 + Math.floor((px * metres) / 16));
  if (!tracks) return;
  let best = 4.5 / metres,
    match: Track | undefined;
  for (const t of tracks) {
    if (Math.abs(x * t.dx + y * t.dy) < 0.9 * d) continue;
    const vx = t.x - px,
      vy = t.y - py;
    const along = -vx * t.dx - vy * t.dy;
    if (along < -1 / metres || along > t.length + 1 / metres) continue;
    const distance = Math.abs(vx * t.dy - vy * t.dx);
    if (distance < best && vy * x - vx * y < 0) {
      best = distance;
      match = t;
    }
  }
  return match;
}

function facilities(sites: Sites, metres: number) {
  const grid = rails(sites.platforms || sites.supports ? sites.tracks : undefined, metres);
  const spans = viaducts(sites, metres, grid);
  const platforms = [];
  const decks = new Map<Point[], { under: boolean; lift: number }>();
  if (sites.platforms)
    for (const { ring, factor } of sites.platforms) {
      const p = frame(ring, factor, metres);
      if (!p || p.length < 5) continue;
      let tunnel = 0,
        open = 0,
        raised = 0;
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1] as Point,
          b = ring[i] as Point;
        const track = neighbour(a, b, factor, grid, metres);
        if (!track) continue;
        const length = Math.abs((b.x - a.x) * p.dx + (b.y - a.y) * p.dy) * factor * metres;
        if (track.tunnel) tunnel += length;
        else if (track.bridge) raised += length;
        else open += length;
      }
      const under = tunnel > p.length * 0.36 && tunnel > 2 * (open + raised);
      const lift =
        raised > open && raised > p.length * 0.36 ? platformLevel(p, ring, factor, spans) : 0;
      decks.set(ring, { under, lift });
      if (!under) platforms.push({ ...p, ring, factor, lift, rail: open + raised > 0 });
    }
  return {
    platforms,
    decks,
    grid,
    spans,
    halls: [] as (Outline & { clearance: number })[],
    passages: sites.passages,
    steps: sites.steps,
    bus: sites.bus,
    shops: sites.shops,
    houses: sites.houses,
    stops: sites.stops,
    metres,
  };
}
type Context = ReturnType<typeof facilities>;

// One analysis for the platform and building layers of a sliced worker tile.
// The feature index lives for this parse. Keying by the source data would
// also keep all these temporary grids in the worker's 1000-tile cache.
const cache = new WeakMap<object, Context>();
export function stationContext(sites: Sites | undefined, tile: Tile, index: object) {
  if (!sites?.platforms?.length && !sites?.shops?.length && !sites?.bus?.length && !sites?.supports)
    return;
  let context = cache.get(index);
  if (!context) {
    context = facilities(sites, unit(tile));
    cache.set(index, context);
  }
  return context;
}

/** A curved canopy can occupy only a sliver of its bounding box. Confirm
 * that its narrow strip follows the same platform along the entire bend. */
function followsPlatform(f: Frame, ring: Point[], factor: number, context: Context) {
  if (f.fill >= 0.8 || f.length < 45 || f.length < 4 * f.width || f.fill * f.width > 11) return;
  let platform: Context["platforms"][number] | undefined;
  for (const part of [-0.4, -0.2, 0, 0.2, 0.4]) {
    const u = part * f.length;
    const { min, max, crossings } = section(f, ring, factor, u);
    if (crossings !== 2 || max - min < 1.3 || max - min > 13) return;
    const p = pointAt(f, u, (min + max) * 0.5);
    if (!platform)
      platform = context.platforms.find(
        (q) =>
          q.length >= f.length * 0.68 &&
          Math.abs(f.dx * q.dx + f.dy * q.dy) > 0.84 &&
          inside(p, q.ring, q.factor, 0.45 / f.metres),
      );
    if (!platform || !inside(p, platform.ring, platform.factor, 0.45 / f.metres)) return;
  }
  if (platform) return { shelter: platform.lift };
}

/** Intersect three sections of the footprint with parallel platforms.
 * A station pin can be on a track, a forecourt or even underground. It
 * isn't enough evidence to open up a building or put an arch over it. */
function classify(
  f: Frame,
  context: Context,
  height: number | undefined,
  base: number,
  cut: boolean,
) {
  const { length, width, dx, dy, metres } = f;
  if (
    length < 5 ||
    width < 1.3 ||
    f.fill < 0.42 ||
    base > 36 ||
    (height !== undefined && (height < 2.5 || height > 60))
  )
    return;
  // A station office wing can cross over the entire hall, or flank it.
  // Leave the surveyed volume intact, including its number of floors.
  if (
    !base &&
    height &&
    height >= 24 &&
    width >= 7 &&
    width <= 32 &&
    length >= 35 &&
    f.fill >= 0.68 &&
    context.platforms.length >= 2 &&
    context.stops?.some((s) => Math.hypot(s.x - f.x, s.y - f.y) * metres < 102)
  ) {
    let count = 0;
    for (const p of context.platforms) {
      if (!p.rail) continue;
      const x = f.x - p.x,
        y = f.y - p.y;
      if (
        Math.abs(x * p.dx + y * p.dy) * metres <= p.length / 2 + 12 &&
        Math.abs(y * p.dx - x * p.dy) * metres <= p.width / 2 + length / 2 + 18 &&
        ++count === 2
      )
        return "wing";
    }
  }
  if (height && height > 43) return;
  let coverage = 0,
    lift = 0,
    crossings = 0,
    beside = 0,
    across = 0,
    trains = 0;
  const pad = 14 / metres;
  for (const p of context.platforms) {
    if (
      p.east < f.west - pad ||
      p.west > f.east + pad ||
      p.south < f.north - pad ||
      p.north > f.south + pad
    )
      continue;
    if (Math.abs(dx * p.dx + dy * p.dy) < 0.88 && p.length > 12) {
      // Enclosed footbridges often cross multiple platforms at right angles.
      if (base >= 3 && length > 18 && width < 13 && Math.abs(dx * p.dx + dy * p.dy) < 0.37) {
        const px = p.x - f.x,
          py = p.y - f.y;
        if (
          Math.abs(px * dx + py * dy) * metres < length / 2 &&
          Math.abs(py * dx - px * dy) * metres < p.length / 2
        )
          across++;
      }
      continue;
    }
    for (const part of [-0.32, 0, 0.32]) {
      const along = length * part;
      const { min, max } = section(f, p.ring, p.factor, along);
      const overlap = Math.min(width / 2, max) - Math.max(-width / 2, min);
      if (overlap > 0.5) {
        coverage += overlap / width;
        lift = Math.max(lift, p.lift);
        crossings++;
        if (p.rail) trains++;
      }
      if (overlap >= -12 && p.length >= 32) beside++;
    }
  }
  if (
    base >= 10 &&
    height &&
    height - base <= 5 &&
    length >= 35 &&
    width >= 7 &&
    length > 2 * width &&
    trains >= 2 &&
    coverage > 0.45
  )
    return "clerestory";
  if (base > 16) return;
  if (across >= 2 && (height ?? base + 4) - base <= 6) return "bridge";
  if (
    width <= 16 &&
    length > 1.6 * width &&
    base < 4 &&
    (height ?? 5) <= 9 &&
    // A side platform is sometimes drawn only up to the edge of its
    // awning. Require the long strip to meet the rail side at every sample.
    (coverage >= 1.4 ||
      (length > 28 && coverage >= 0.85) ||
      (!height && length > 4 * width && width <= 11 && trains >= 3 && coverage >= 0.21))
  )
    return { shelter: lift };
  if (
    length >= (cut ? 17 : 45) &&
    width >= 15 &&
    // A very wide fragment may be the outer outline around several
    // separately mapped vaults. Require the whole perimeter in that case.
    (width < 155 || (!cut && width < 200 && trains >= 8)) &&
    (length > 1.25 * width || cut) &&
    f.fill >= 0.6 &&
    (height === undefined || height - base >= 7) &&
    crossings >= 4 &&
    trains >= 2 &&
    coverage > 0.4
  )
    return "hall";
  if (base || beside < 2 || width < 6 || length < 14 || (height ?? 10) < 6 || length * width < 175)
    return;
  if (
    context.stops?.some((p) => {
      const x = (p.x - f.x) * metres,
        y = (p.y - f.y) * metres;
      return (
        Math.max(0, Math.abs(x * dx + y * dy) - length / 2) ** 2 +
          Math.max(0, Math.abs(y * dx - x * dy) - width / 2) ** 2 <=
        38 ** 2
      );
    })
  )
    // A compact building alongside the tracks usually has occupied
    // floors over the ticket hall. A glass curtain wall fits large concourses.
    return !cut &&
      length >= 22 &&
      length <= 87 &&
      width >= 10 &&
      width <= 23 &&
      length > 1.8 * width &&
      f.fill > 0.58 &&
      coverage < 0.15 &&
      (height ?? 11) <= 16
      ? "pavilion"
      : "station";
}

/** A shop or room mapped as a part inside the hall shouldn't poke through
 * the vault just because the default for an unmeasured building is 8 m. */
export function lowHall(
  context: Context,
  feature: Feature & { extent: number; loadGeometry(): Point[][] },
  whole: Outline | undefined,
) {
  const { kind, height, min_height } = feature.properties;
  if (kind !== "building" || !height || height < 7 || height > 17 || min_height) return;
  const rings = whole?.rings ?? feature.loadGeometry();
  const ring = rings[0],
    factor = whole?.factor ?? 8192 / feature.extent;
  if (!ring || rings.length !== 1 || ring.length > 128) return;
  const f = frame(ring, factor, context.metres);
  if (f && f.width >= 15 && classify(f, context, height, 0, false) === "hall")
    context.halls.push({ ring, factor, clearance: Math.min(7, height * 0.42) });
}

/** The stairs tell us which end of a little building joins a footbridge.
 * Only use a ramp if the mapped steps span this exact footprint. A short
 * shaft touching the bridge on a platform can use the bridge's height. */
function access(f: Frame, local: Context, ring: Point[]) {
  if (
    !local.passages ||
    !local.platforms.length ||
    f.width < 1.7 ||
    f.width > 6 ||
    f.length > 28 ||
    f.length < 2.6 ||
    ring.length !== 5 ||
    f.fill < 0.84 ||
    f.length / f.metres > 21000
  )
    return;
  const eps = 0.68 / f.metres;
  if (!local.platforms.some((p) => inside(f, p.ring, p.factor, eps * 2))) return;
  for (const sign of [-1, 1]) {
    const end = pointAt(f, (sign * f.length) / 2, 0);
    const bridge = local.passages.find((p) => p.height <= 22 && inside(end, p.ring, p.factor, eps));
    if (!bridge) continue;
    if (f.length <= 6) return { bridge, sign: 0 };
    const far = pointAt(f, (-sign * f.length) / 2, 0);
    if (
      local.steps?.some((step) => {
        const a = step.ring[0],
          b = step.ring[step.ring.length - 1];
        const close = (p: Point, q: Point) =>
          Math.hypot(p.x * step.factor - q.x, p.y * step.factor - q.y) * f.metres < 1.45;
        return a && b && ((close(a, end) && close(b, far)) || (close(b, end) && close(a, far)));
      })
    )
      return { bridge, sign };
  }
}

function touches(a: Point[], scale: number, b: Point[], factor: number, metres: number) {
  return a.some((p) =>
    inside({ x: p.x * scale, y: p.y * scale }, b, factor, 0.5 / (metres * factor)),
  );
}

/** Keep the ordinary extrusion, with a different facade, for occupied buildings. */
export function station(
  bucket: Bucket,
  tile: Tile,
  feature: Feature,
  polygon: Point[][],
  whole: Outline | undefined,
  local: Context,
  estimates?: Uint8Array,
) {
  const { height, min_height: base = 0, kind } = feature.properties;
  if (
    (kind !== "building" && kind !== "building_part") ||
    polygon.length !== 1 ||
    (whole?.rings && whole.rings.length > 1)
  )
    return;
  const ring = whole?.ring ?? polygon[0],
    factor = whole?.factor ?? 1;
  if (!ring || ring.length < 4 || ring.length > 128) return;
  const arcade = local.spans?.get(feature.properties);
  if (arcade) {
    estimate(feature, estimates, arcade.height);
    return 4100;
  }
  if (kind === "building_part" && !base && height === undefined) {
    for (const hall of local.halls) {
      if (
        !ring.every((p) => inside({ x: p.x * factor, y: p.y * factor }, hall.ring, hall.factor, 1))
      )
        continue;
      estimate(feature, estimates, hall.clearance);
      return false;
    }
  }
  // A station somewhere on the parent tile should not make us measure
  // every flat or office. Reject streets with no possible match first.
  const corner = ring[0] as Point;
  const px = corner.x * factor,
    py = corner.y * factor;
  const close = (p: Point, r: number) => Math.abs(p.x - px) < r && Math.abs(p.y - py) < r;
  const small = kind === "building" && !base && (height ?? 3) <= 5.5;
  const food =
    small &&
    ring.length === 5 &&
    local.shops?.some((p) => close(p, 15 / local.metres) && inside(p, ring, factor));
  const bus =
    small && local.bus?.some((p) => close(p, 90 / local.metres) && inside(p, ring, factor));
  if (!food && !bus) {
    // All vertices must be measured for a possible hall. For a small
    // building a coarse proximity check can reject the whole street.
    const pad = (ring.length > 8 ? 240 : 80) / local.metres;
    if (
      !local.platforms.some(
        (p) =>
          px >= p.west - pad && px <= p.east + pad && py >= p.north - pad && py <= p.south + pad,
      )
    )
      return;
  }
  let model: "kiosk" | "bus" | ReturnType<typeof classify>;
  const f = frame(ring, factor, local.metres);
  if (!f) return;
  const edge = sourceEdge(f, tile);
  const link = small && height === undefined && !food && !bus ? access(f, local, ring) : undefined;
  if (link) model = "bridge";
  else if (
    food &&
    f.length <= 13 &&
    f.width >= 2.3 &&
    f.width <= 6.5 &&
    f.fill >= 0.8 &&
    f.length * f.width < 65 &&
    f.length / local.metres < 15000 &&
    // Reject a café in a terrace. Test both sides of the shared wall,
    // allowing for different surveys and half a metre of rounding.
    !local.houses?.some(
      (b) =>
        b.properties !== feature.properties &&
        (touches(ring, factor, b.ring, b.factor, local.metres) ||
          touches(b.ring, b.factor, ring, factor, local.metres)),
    )
  )
    model = "kiosk";
  else if (
    bus &&
    f.length >= 3 &&
    f.width >= 1.2 &&
    f.width <= 5 &&
    f.length >= 1.7 * f.width &&
    f.length <= 85 &&
    f.fill > 0.64
  )
    model = "bus";
  else {
    const cut = edge === "cut";
    if (base < 4 && (height ?? 5) >= 2.5 && (height ?? 5) <= 9)
      model = followsPlatform(f, ring, factor, local);
    model ??= classify(f, local, height, base, cut);
    if (
      cut &&
      f.width >= 25 &&
      f.length < 2.8 * f.width &&
      (height ?? 20) >= 10 &&
      model !== "hall"
    ) {
      const rotated = { ...f, dx: -f.dy, dy: f.dx, width: f.length, length: f.width };
      if (classify(rotated, local, height, base, true) === "hall") {
        Object.assign(f, rotated);
        model = "hall";
      }
    }
  }
  if (!model) return;
  // Only an unmeasured canopy inherits its platform's viaduct level.
  const floor = base || (height === undefined && typeof model === "object" ? model.shelter : 0);
  let h = height;
  if (h === undefined) {
    if (link) h = link.bridge.height;
    else if (model === "kiosk") h = 3.1;
    else if (model === "bus") h = 3.8;
    else if (typeof model === "object") h = floor + (f.width >= 5 ? 5 : 3.9);
    else if (model === "hall") h = Math.min(25, base + 9 + Math.round(f.width * 0.255));
    else h = edge ? 8 : 11;
    estimate(feature, estimates, h);
  }
  if (link?.sign) {
    stairwell(bucket, f, link.sign, link.bridge.base, link.bridge.height);
    return true;
  }
  if (model === "wing") return 4098;
  if (model === "station" || model === "bridge") return 4096;
  if (model === "kiosk") {
    kiosk(bucket, ring, factor, f, h);
    return true;
  }
  const cut = polygon[0] as Point[];
  cover(
    bucket,
    tile,
    f,
    cut,
    h,
    floor,
    model === "hall" || model === "clerestory"
      ? "hall"
      : model === "pavilion"
        ? "pavilion"
        : "shelter",
    typeof model === "object" && f.fill < 0.8 ? { ring, factor } : undefined,
  );
  return true;
}

/** The platform itself uses MapLibre's triangulation (including holes).
 * A narrow inset strip follows the surveyed edge, including curves. */
export function platform(
  bucket: Bucket,
  tile: Tile,
  polygon: Point[][],
  whole?: Outline,
  local?: Context,
) {
  const deck = whole && local?.decks.get(whole.ring);
  if (deck?.under) return true;
  const lift = deck?.lift ?? 0;
  const metres = unit(tile);
  if (tile.z >= 17 && deck && local?.grid.size)
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1] as Point,
          b = ring[i] as Point;
        if (cutEdge(a, b)) continue;
        const x = b.x - a.x,
          y = b.y - a.y,
          d = Math.sqrt(x * x + y * y);
        const track = neighbour(a, b, 1, local.grid, metres);
        if (d * metres < 0.4 || !track || track.tunnel) continue;
        const w = 0.85 / (metres * d);
        const strip = mesh(bucket, 4, lift > 1.25);
        const first = strip.add(a.x, a.y, 0.79 + lift, 3, 52, 0, 0);
        strip.add(b.x, b.y, 0.79 + lift, 3, 52, 0, d * metres);
        strip.add(a.x - y * w, a.y + x * w, 0.79 + lift, 3, 52, 0.85, 0);
        strip.add(b.x - y * w, b.y + x * w, 0.79 + lift, 3, 52, 0.85, d * metres);
        strip.strip(first);
      }
    }
  return 4096 + Math.round(lift * 100);
}
