import type { Map as MapLibreMap } from "maplibre-gl";

/**
 * Whether WebGL runs on the CPU, and the lite map's resolution (see renderer.ts). No storage
 * and no React here: the embeddable map (src/embed/main.ts) uses these too.
 */

const SOFTWARE_RENDERER = /llvmpipe|softpipe|swiftshader|swrast|software|basic render/i;
/** Full HD: what software WebGL can still move at a usable frame rate. */
const LITE_MAX_PIXELS = 1920 * 1080;
const LITE_MIN_RATIO = 0.75;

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
 * Canvas resolution for the lite map, or undefined to follow the screen. No high-DPI, and
 * large windows are drawn at up to Full HD (software WebGL slows down with every pixel).
 */
export function litePixelRatio(width: number, height: number, dpr: number): number | undefined {
  const fit = Math.sqrt(LITE_MAX_PIXELS / Math.max(1, width * height));
  const ratio = Math.min(1, dpr, Math.max(LITE_MIN_RATIO, fit));
  return ratio < dpr ? ratio : undefined;
}

/** Adjust a live canvas when we know its renderer, on resize and when the setting changes. */
export function syncPixelRatio(map: MapLibreMap, lite: boolean) {
  const container = map.getContainer();
  const ratio = lite
    ? litePixelRatio(container.clientWidth, container.clientHeight, window.devicePixelRatio)
    : undefined;
  // setPixelRatio fires "resize" again. MapLibre documents null to follow the screen again.
  if (map.getPixelRatio() !== (ratio ?? window.devicePixelRatio))
    map.setPixelRatio((ratio ?? null) as number);
}
