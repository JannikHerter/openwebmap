import type { Map as MapLibreMap } from "maplibre-gl";

/**
 * Whether WebGL runs on the CPU, and the lite map's resolution (see renderer.ts). No storage
 * and no React here: the embeddable map (src/embed/main.ts) uses these too.
 */

const SOFTWARE_RENDERER = /llvmpipe|softpipe|swiftshader|swrast|software|basic render/i;
/** Full HD: what software WebGL can still move at a usable frame rate. */
const LITE_MAX_PIXELS = 1920 * 1080;
const LITE_MIN_RATIO = 0.75;
/** At rest a frame is drawn once, not 60 times a second: a 1440p screen's own pixels. */
const RESTING_MAX_PIXELS = 2560 * 1440;
/** Sharp this long after a move even when the map never goes idle (a slow tile, an animation). */
const REST_MS = 1000;
/** An idle map may be between two moves: navigation's follow each other after about 100 ms. */
const IDLE_MS = 300;

export function isSoftwareRenderer(name: string): boolean {
  return SOFTWARE_RENDERER.test(name);
}

let detected: boolean | undefined;

/**
 * Whether WebGL runs on the CPU here. Asked afresh on every page load and not stored: after a
 * driver fix, browsers restore a session's storage along with its tabs. Reuse the map's
 * actual context at startup. Only dispose of a canvas we created for the check ourselves.
 */
export function usesSoftwareRendering(canvas?: HTMLCanvasElement): boolean {
  if (detected !== undefined) return detected;
  detected = false;
  try {
    const gl = (canvas ?? document.createElement("canvas")).getContext("webgl2");
    if (!gl) return detected;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name: unknown = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    if (!canvas) gl.getExtension("WEBGL_lose_context")?.loseContext();
    detected = typeof name === "string" && isSoftwareRenderer(name);
  } catch {
    // no WebGL details: keep the full style
  }
  return detected;
}

/**
 * Canvas resolution for the lite map while it moves, or undefined to follow the screen. No
 * high-DPI, and large windows are drawn at up to Full HD (software WebGL slows down with
 * every pixel).
 */
export function litePixelRatio(width: number, height: number, dpr: number): number | undefined {
  const fit = Math.sqrt(LITE_MAX_PIXELS / Math.max(1, width * height));
  const ratio = Math.min(1, dpr, Math.max(LITE_MIN_RATIO, fit));
  return ratio < dpr ? ratio : undefined;
}

/**
 * The lite map's resolution once it has come to rest: the screen's own where a single frame
 * allows it, and never below one pixel per CSS pixel. Stretching a smaller canvas over the
 * window smears the labels.
 */
export function restingPixelRatio(width: number, height: number, dpr: number): number {
  const fit = Math.sqrt(RESTING_MAX_PIXELS / Math.max(1, width * height));
  return Math.min(dpr, Math.max(1, fit));
}

/**
 * Draws the lite map coarsely while it moves and sharply at rest. Returns how to stop that.
 *
 * Uses MapLibre's internals (6.19): the public setPixelRatio() also stops gestures and sends
 * movestart, moveend and resize, as if the visitor had moved the map or resized the window.
 */
export function sharpenAtRest(map: MapLibreMap): () => void {
  let coarse = true;
  let stopped = false;
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const clearTimers = () => {
    clearTimeout(restTimer);
    clearTimeout(idleTimer);
  };

  const draw = () => {
    if (stopped) return;
    const { clientWidth, clientHeight } = map.getContainer();
    const dpr = window.devicePixelRatio;
    const ratio = coarse
      ? (litePixelRatio(clientWidth, clientHeight, dpr) ?? dpr)
      : restingPixelRatio(clientWidth, clientHeight, dpr);
    if (map.getPixelRatio() === ratio) return;
    // null follows the screen, as in syncPixelRatio
    map._overridePixelRatio = ratio === dpr ? null : ratio;
    map._resizeInternal(false);
  };
  // Both change it right before the next frame is drawn: resizing a canvas clears it.
  const onMove = () => {
    clearTimers();
    map._requestRenderFrame(() => {
      // A jump is over by now and stays sharp: navigation without animation makes one per fix.
      if (map.isMoving()) coarse = true;
      draw();
    });
  };
  const onRest = () => {
    clearTimers();
    if (!coarse || map.isMoving()) return;
    coarse = false;
    map._requestRenderFrame(draw);
  };
  const onMoveEnd = () => {
    clearTimeout(restTimer);
    restTimer = setTimeout(onRest, REST_MS);
  };
  const onIdle = () => {
    clearTimeout(idleTimer);
    // not when it is sharp already: the sharp frame ends in an "idle" too
    if (coarse) idleTimer = setTimeout(onRest, IDLE_MS);
  };

  // a new window size comes with a movestart and moveend of its own
  map.on("movestart", onMove);
  map.on("moveend", onMoveEnd);
  map.on("idle", onIdle);
  onMoveEnd();
  return () => {
    stopped = true;
    clearTimers();
    map.off("movestart", onMove);
    map.off("moveend", onMoveEnd);
    map.off("idle", onIdle);
  };
}

/** Adjust a live canvas when we know its renderer, at startup and when the setting changes. */
export function syncPixelRatio(map: MapLibreMap, lite: boolean) {
  const container = map.getContainer();
  const ratio = lite
    ? litePixelRatio(container.clientWidth, container.clientHeight, window.devicePixelRatio)
    : undefined;
  // setPixelRatio fires "resize" again. MapLibre documents null to follow the screen again.
  if (map.getPixelRatio() !== (ratio ?? window.devicePixelRatio))
    map.setPixelRatio((ratio ?? null) as number);
}
