import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end smoke tests against a running stack (gateway + services, see docs/development.md).
 *   pnpm --filter @openwebmap/web test:e2e        dev server (starts Vite if needed)
 *   pnpm --filter @openwebmap/web test:e2e:prod   built app through the gateway on :8080
 *                                                  (run `pnpm --filter @openwebmap/web build` first)
 */
const baseURL = process.env.OWM_BASE_URL ?? "http://localhost:5173";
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
        webServer: { command: "pnpm dev", url: "http://localhost:5173", reuseExistingServer: true },
      }
    : {}),
});
