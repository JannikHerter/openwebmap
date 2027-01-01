import type { Map as MapLibreMap, Marker, PaddingOptions } from "maplibre-gl";
import type { TunnelEdge } from "../directions/routeDetails.ts";
import { distanceM, type LngLat, pointAlong, type Snap } from "../lib/geo.ts";
import { gl } from "../map/gl.ts";

/** A last fix can be just short of the portal. Follow only connected tunnel
 * edges, at the entry speed capped by the lowest posted limit ahead. */
export function tunnelRide(edges: TunnelEdge[], alongM: number, speedMps?: number) {
  if (speedMps !== undefined && speedMps < 2) return;
  let exitM = alongM;
  let speed = speedMps ?? Infinity;
  for (const edge of edges) {
    if (edge.toM <= exitM) continue;
    const gap = exitM === alongM ? Math.max(15, 2 * (speedMps ?? 0)) : 1;
    if (edge.fromM > exitM + gap) break;
    exitM = edge.toM;
    if (edge.kph !== undefined) speed = Math.min(speed, edge.kph / 3.6);
  }
  if (exitM > alongM && Number.isFinite(speed)) return { exitM, speed };
}

type Spot = Pick<Snap, "point" | "alongM" | "index">;

/** The displayed position can be partway to the last GPS fix when the next one arrives. */
export interface RideFrame {
  at: LngLat;
  heading: number;
  snap?: Spot;
  takenMs: number;
}

/** Stay on the road through a bend. Begin at the earlier of the two segments
 * so the work per frame depends only on the distance between fixes. */
function betweenFixes(shape: LngLat[], cum: number[], a: Spot, b: Spot, t: number): Spot {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const alongM = a.alongM + (b.alongM - a.alongM) * t;
  return { ...pointAlong(shape, cum, alongM, Math.min(a.index, b.index)), alongM };
}

/**
 * Follow the same point with the camera, vehicle and grey line. A new fix
 * starts a linear leg from the last frame, not another acceleration from rest.
 * MapLibre supplies the frames and interrupts them on a gesture. Guidance uses only
 * real fixes, even when the map estimates movement through a tunnel.
 */
export function ride(
  map: MapLibreMap,
  marker: Marker,
  shape: LngLat[],
  cum: number[],
  from: RideFrame | undefined,
  to: RideFrame,
  view: { bearing: number; zoom: number; pitch: number; padding: PaddingOptions },
  immediate: boolean,
  show: (frame: RideFrame, drawLine: boolean) => void,
): (() => void) | undefined {
  const elapsed = from ? to.takenMs - from.takenMs : 0;
  const along = from?.snap && to.snap ? Math.abs(to.snap.alongM - from.snap.alongM) : 0;
  const center = map.getCenter().toArray();
  const padding = map.getPadding();
  const place = (drawLine: boolean) => {
    marker.setLngLat(to.at).setRotation(to.heading);
    show(to, drawLine);
  };
  // Some devices send a position every second even while standing at a light.
  if (
    from &&
    distanceM(center, to.at) < 0.05 &&
    Math.abs(map.getZoom() - view.zoom) < 0.001 &&
    Math.abs(map.getPitch() - view.pitch) < 0.01 &&
    Math.abs(angleChange(map.getBearing(), view.bearing)) < 0.01 &&
    padding.top === view.padding.top &&
    padding.bottom === view.padding.bottom
  ) {
    // A regular fix can beat the last frame by a few ms. Finish that move
    // once, including its driven line, without starting another second of frames.
    const finishing = map.isMoving();
    if (finishing) map.easeTo({ ...view, center: to.at, duration: 0 }, { driving: true });
    place(finishing);
    return;
  }
  const catchingUp = from && distanceM(from.at, center) > 2;
  if (
    !from ||
    elapsed <= 0 ||
    elapsed > 2500 ||
    along > 150 ||
    distanceM(from.at, to.at) > 150 ||
    catchingUp
  ) {
    // Entering guidance, recentering or coming out of a tunnel: keep the
    // marker at its real location while the camera catches up.
    place(true);
    // Frequent fixes must also leave time to finish the initial move.
    const duration = catchingUp && elapsed > 0 ? Math.min(900, elapsed * 0.8) : 900;
    map.easeTo({ ...view, center: to.at, duration: immediate ? 0 : duration }, { driving: true });
    return;
  }

  const turn = angleChange(from.heading, to.heading);
  let t = 0;
  let spot = from.snap;
  let drawn = -Infinity;
  const move = () => {
    const now = performance.now();
    const draw = t === 1 || now - drawn >= 200;
    if (draw) drawn = now;
    const at = map.getCenter().toArray();
    const heading = t === 1 ? to.heading : from.heading + turn * t;
    marker.setLngLat(at).setRotation(heading);
    show({ at, heading, snap: spot, takenMs: to.takenMs }, draw);
  };
  const finish = () => {
    map.off("move", move);
    map.off("moveend", finish);
    if (from.snap && to.snap) map.setTransformCameraUpdate(null);
  };
  // easeTo ends the previous move synchronously without cancelling a starting drag.
  // Attach our listeners only after that move's end event.
  map.easeTo(
    {
      ...view,
      center: to.at,
      duration: Math.min(elapsed, 1300),
      easing: (k) => {
        t = k;
        spot =
          from.snap && to.snap
            ? betweenFixes(shape, cum, from.snap, to.snap, k)
            : k === 1
              ? to.snap
              : undefined;
        return k;
      },
    },
    { driving: true },
  );
  if (!map.isMoving()) {
    // With reduced motion MapLibre has already arrived, without calling easing.
    place(true);
    return;
  }
  map.on("move", move);
  map.on("moveend", finish);
  // Constrain just this animation. A pan, overview or resize is free to
  // move the camera immediately, even midway through the turn.
  if (from.snap && to.snap)
    map.setTransformCameraUpdate(() => (spot ? { center: new gl.LngLat(...spot.point) } : {}));
  return finish;
}

const angleChange = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;
