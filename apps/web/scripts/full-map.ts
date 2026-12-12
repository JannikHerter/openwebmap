import type { BrowserContextOptions } from "@playwright/test";

/**
 * Headless Chromium draws WebGL on the CPU (SwiftShader), and on such a renderer the app picks
 * the lite map (map/renderer.ts): no 3D buildings, and no high-DPI. The e2e tests and the
 * screenshot scripts look at the normal map instead, through the same setting a visitor can
 * choose (Settings → map detail → full).
 */
export function fullMapStorage(url: string): BrowserContextOptions["storageState"] {
  return {
    cookies: [],
    origins: [
      {
        origin: new URL(url).origin,
        localStorage: [{ name: "owm:map-detail", value: JSON.stringify("full") }],
      },
    ],
  };
}
