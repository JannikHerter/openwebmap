/**
 * Browsers fall back to drawing WebGL on the CPU when they can't use the graphics driver (for
 * example a Flatpak browser whose NVIDIA runtime doesn't match the installed driver). The map
 * then gets a lighter style, see `lite` in `buildStyle`.
 */

const SOFTWARE_RENDERER = /llvmpipe|softpipe|swiftshader|swrast|software|basic render/i;

export function isSoftwareRenderer(name: string): boolean {
  return SOFTWARE_RENDERER.test(name);
}

let detected: boolean | undefined;

/** Whether WebGL runs on the CPU here. Checked once, with a throwaway context. */
export function usesSoftwareRendering(): boolean {
  if (detected !== undefined) return detected;
  detected = false;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return detected;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name: unknown = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    detected = typeof name === "string" && isSoftwareRenderer(name);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    // no WebGL details: keep the full style
  }
  return detected;
}
