import { readStored, useStored } from "../lib/storage.ts";

/**
 * Browsers fall back to drawing WebGL on the CPU when they can't use the graphics driver (for
 * example a Flatpak browser whose NVIDIA runtime doesn't match the installed driver). The map
 * then gets a lighter style, see `lite` in `buildStyle`. The choice is also in the settings:
 * privacy modes hide the renderer's name, and some people prefer detail over smoothness.
 */
export type MapDetail = "auto" | "full" | "light";

const KEY = "map-detail";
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
 * driver fix, browsers restore a session's storage along with its tabs.
 */
export function usesSoftwareRendering(): boolean {
  if (detected !== undefined) return detected;
  detected = false;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return detected;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name: unknown = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    detected = typeof name === "string" && isSoftwareRenderer(name);
  } catch {
    // no WebGL details: keep the full style
  }
  return detected;
}

function parseDetail(value: unknown): MapDetail {
  return value === "full" || value === "light" ? value : "auto";
}

export function readMapDetail(): MapDetail {
  return parseDetail(readStored<unknown>(KEY, "auto"));
}

export function useMapDetail(): [MapDetail, (detail: MapDetail) => void] {
  const [stored, setStored] = useStored<unknown>(KEY, "auto");
  return [parseDetail(stored), setStored];
}

export function isLite(detail: MapDetail): boolean {
  return detail === "light" || (detail === "auto" && usesSoftwareRendering());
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
