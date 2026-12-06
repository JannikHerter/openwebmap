import { defineConfig, devices } from "@playwright/test";
import { devUrl } from "./dev-server.ts";

/**
 * End-to-end smoke tests against a running stack (gateway + services, see docs/development.md).
 *   pnpm --filter @openwebmap/web test:e2e        this checkout's dev server (dev-server.ts:
 *                                                  5173, in a worktree its own port; starts
 *                                                  Vite if needed, refuses another checkout's)
 *   pnpm --filter @openwebmap/web test:e2e:prod   built app through the gateway on :8080
 *                                                  (run `pnpm --filter @openwebmap/web build` first)
 */
const baseURL = process.env.OWM_BASE_URL ?? devUrl.replace(/\/$/, "");
const devServer = !process.env.OWM_BASE_URL;

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  timeout: 60_000,
  use: {
    baseURL,
    locale: "en-US",
    geolocation: { latitude: 52.52, longitude: 13.405 },
    permissions: ["geolocation"],
    // the offline test turns it on; everywhere else `page.route` must see every request
    serviceWorkers: "block",
    // headless Chromium has no GPU: test the normal map, not the lite one it would detect
    storageState: {
      cookies: [],
      origins: [{ origin: baseURL, localStorage: [{ name: "owm:map-detail", value: '"full"' }] }],
    },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  ...(devServer
    ? {
        webServer: { command: "pnpm dev", url: devUrl, reuseExistingServer: true },
        // after webServer has started (or found) the server: is it this checkout's?
        globalSetup: "./e2e/global-setup.ts",
      }
    : {}),
});
