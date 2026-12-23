/** Build once, then serve static files with the same API proxies as the dev server. */
import { execFileSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
import { join } from "node:path";
import { preview } from "vite";
import { cacheDir, cached } from "../../../scripts/dev/cache.ts";
import { devPort } from "../dev-server.ts";
import { bundleKey } from "./test-bundle.ts";

const outDir = cached(join(cacheDir(), "web-bundle"), bundleKey, (dir) => {
  // Separate process so the bundler's heap is gone before Chromium starts.
  const { ROLLDOWN_WORKER_THREADS: _, ...env } = process.env;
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
    { stdio: "inherit", env: { ...env, NODE_ENV: "production" } },
  );
});
const server = await preview({
  mode: "e2e",
  plugins: [
    {
      name: "owm-test-server",
      configurePreviewServer({ config, httpServer, middlewares }) {
        const proxies = Object.entries(config.preview.proxy ?? {});
        // Keeps the connections to the gateway open: without an agent every request, so every map
        // tile, opens one of its own, with a TLS handshake where that is openwebmap.org.
        // It closes an idle one itself, before the other side does as a request goes out on it.
        const idle = { keepAlive: true, timeout: 60_000 };
        const agents = {
          "http:": new http.Agent(idle),
          "https:": new https.Agent(idle),
        };
        for (const [, proxy] of proxies)
          if (typeof proxy === "object")
            proxy.agent = agents[new URL(String(proxy.target)).protocol as keyof typeof agents];
        // Then the browser's side stays open too, and by default Node closes it after 5 idle
        // seconds: also just as Playwright's route.fetch() sends its next request (ECONNRESET).
        if ("keepAliveTimeout" in httpServer) httpServer.keepAliveTimeout = 0;
        // Vite would gzip the whole app again for every test, and Chrome unpack it
        middlewares.use((req, _res, next) => {
          if (!proxies.some(([path]) => req.url?.startsWith(path)))
            delete req.headers["accept-encoding"];
          next();
        });
      },
    },
  ],
  build: { outDir },
  preview: { port: devPort, strictPort: true },
});
// Playwright starts this server in a separate process group. If the runner dies
// without teardown, its stdin pipe closes. Read it so Node delivers the end event.
process.stdin.once("end", () => void server.close());
process.stdin.resume();
