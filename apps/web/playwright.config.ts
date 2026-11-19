import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end smoke tests against a running stack (gateway + services, see docs/development.md).
 *   pnpm --filter @openwebmap/web test:e2e
 * Starts the Vite dev server if it isn't running.
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  timeout: 60_000,
  use: {
    baseURL: "http://localhost:5173",
    locale: "en-US",
    geolocation: { latitude: 52.52, longitude: 13.405 },
    permissions: ["geolocation"],
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:5173",
    reuseExistingServer: true,
  },
});
