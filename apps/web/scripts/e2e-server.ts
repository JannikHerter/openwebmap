/** Build once, then serve static files with the same API proxies as the dev server. */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { preview } from "vite";
import { cacheDir, cached } from "../../../scripts/dev/cache.ts";
import { devPort } from "../dev-server.ts";
import { bundleKey } from "./test-bundle.ts";

const outDir = cached(join(cacheDir(), "web-bundle"), bundleKey, (dir) => {
  // Separate process so the bundler's heap is gone before Chromium starts.
  execFileSync(
    "vite",
    [
      "build",
      "--mode",
      "e2e",
      "--config",
      "e2e/vite.config.ts",
      "--outDir",
      dir,
      "--emptyOutDir",
      "--logLevel",
      "warn",
    ],
    { stdio: "inherit", env: { ...process.env, NODE_ENV: "development" } },
  );
});
await preview({ mode: "e2e", build: { outDir }, preview: { port: devPort, strictPort: true } });
