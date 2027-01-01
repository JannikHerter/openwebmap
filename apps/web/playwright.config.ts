import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { devUrl, previewPort } from "./dev-server.ts";
import { fullMapStorage } from "./scripts/full-map.ts";
import { unbundled } from "./scripts/test-bundle.ts";

/**
 * End-to-end smoke tests against a running stack (gateway + services, see docs/development.md).
 *   pnpm --filter @openwebmap/web test:e2e        this checkout's server (dev-server.ts:
 *                                                  5173, in a worktree its own port; starts
 *                                                  a test bundle on Linux unless Vite is running)
 *   pnpm --filter @openwebmap/web test:e2e:prod   built app through the gateway on :8080
 *                                                  (run `pnpm --filter @openwebmap/web build` first)
 */
// Own the preview process: never reuse another build or point at the shared gateway.
const preview = process.env.OWM_E2E_PREVIEW === "1";
const baseURL = preview
  ? `http://127.0.0.1:${previewPort}`
  : (process.env.OWM_BASE_URL ?? devUrl.replace(/\/$/, ""));
const devServer = !process.env.OWM_BASE_URL;
// Most tests don't draw the map (e2e/fixtures.ts). For those that do (`@draws`): on the GPU
// where there is one (docs/development.md#shared-machine):
// SwiftShader, headless Chromium's default, renders it on the CPU, ~8 cores per browser
// while the map moves. CI has no GPU. OWM_E2E_GPU=1/0 forces it on or off.
const gpu =
  process.env.OWM_E2E_GPU === undefined
    ? !process.env.CI && existsSync("/dev/dri/renderD128")
    : process.env.OWM_E2E_GPU === "1";
// Parallel browsers on a machine that other agent threads share; CI: Playwright's default.
// OWM_E2E_WORKERS: a number or a share of the cores ("50%").
const workersEnv = process.env.OWM_E2E_WORKERS;
const workers = workersEnv
  ? /^\d+$/.test(workersEnv)
    ? Number(workersEnv)
    : workersEnv
  : process.env.CI
    ? undefined
    : 3;

export default defineConfig({
  testDir: "e2e",
  // Vitest walks apps/web during pnpm check. Playwright clears and recreates its
  // results while it runs, which would invalidate a concurrent check's recording.
  outputDir: process.env.CI ? "test-results" : "../../data/test-results",
  testMatch: "**/*.e2e.ts",
  timeout: 60_000,
  workers,
  use: {
    baseURL,
    launchOptions: { args: gpu ? ["--use-angle=gl-egl", "--ignore-gpu-blocklist"] : [] },
    locale: "en-US",
    geolocation: { latitude: 52.52, longitude: 13.405 },
    permissions: ["geolocation"],
    // the offline test turns it on; everywhere else `page.route` must see every request
    serviceWorkers: "block",
    // without a GPU (SwiftShader): test the normal map, not the lite one the app would pick
    storageState: fullMapStorage(baseURL),
  },
  projects: [
    // Without the tests of the phone's layout, tagged `@phone`. (A test that skips itself here
    // costs a browser and a page all the same.)
    { name: "desktop", grepInvert: /@phone/, use: { ...devices["Desktop Chrome"] } },
    // Without the tests tagged `@desktop`: what they check (requests, the URL, saved data, map
    // layers, texts) is the same code in both layouts (docs/development.md#tests).
    { name: "mobile", grepInvert: /@desktop/, use: { ...devices["Pixel 7"] } },
  ],
  // after webServer has started (or found) the server: is it this checkout's? And does the
  // Docker stack run old code (a notice)?
  globalSetup: "./e2e/global-setup.ts",
  ...(preview
    ? { webServer: { command: "pnpm preview", url: baseURL, reuseExistingServer: false } }
    : devServer
      ? {
          webServer: {
            command: unbundled ? "pnpm dev" : "node scripts/e2e-server.ts",
            // the bundler's threads are of no use to the server, and starting them costs more CPU
            // than all else it does (the build itself uses them all, scripts/e2e-server.ts)
            env: unbundled ? {} : { ROLLDOWN_WORKER_THREADS: "1" },
            url: devUrl,
            reuseExistingServer: true,
            timeout: 180_000,
          },
        }
      : {}),
});
