import { readStored, useStored } from "../lib/storage.ts";
import { usesSoftwareRendering } from "./software.ts";

export { isSoftwareRenderer, litePixelRatio, usesSoftwareRendering } from "./software.ts";

/**
 * Browsers fall back to drawing WebGL on the CPU when they can't use the graphics driver (for
 * example a Flatpak browser whose NVIDIA runtime doesn't match the installed driver). The map
 * then gets a lighter style, see `lite` in `buildStyle`. The choice is also in the settings:
 * privacy modes hide the renderer's name, and some people prefer detail over smoothness.
 */
export type MapDetail = "auto" | "full" | "light";

const KEY = "map-detail";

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

export function isLite(detail: MapDetail, canvas: HTMLCanvasElement): boolean {
  return detail === "light" || (detail === "auto" && usesSoftwareRendering(canvas));
}
