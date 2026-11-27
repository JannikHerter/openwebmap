import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Lists every bundle file in the page (`<script type="application/json" id="owm-app-files">`)
 * so the service worker, which caches the /assets/ files the page names, keeps the views that
 * load on first use too: the app then works offline even in a view not opened before.
 * Nothing is downloaded by browsers without the service worker.
 */
function listAppFiles(): Plugin {
  return {
    name: "owm-list-app-files",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const files = Object.values(ctx.bundle ?? {})
          .filter((f) => f.fileName.startsWith("assets/"))
          .map((f) => `/${f.fileName}`)
          .sort();
        return [
          {
            tag: "script",
            attrs: { type: "application/json", id: "owm-app-files" },
            children: JSON.stringify(files),
            injectTo: "body",
          },
        ];
      },
    },
  };
}

// In development all backend requests go to the local gateway started with
// `pnpm infra:up` (see infra/docker-compose.yml). Override with OWM_GATEWAY.
const gateway = process.env.OWM_GATEWAY ?? "http://127.0.0.1:8080";
// Public transport goes through the gateway too (it only lets the endpoints the app uses
// through). Set OWM_TRANSIT to talk to a MOTIS directly, e.g. http://127.0.0.1:8095, and
// OWM_TRANSIT_PLAN for plans (MOTIS has no street graph: plans from coordinates need the
// transit service, e.g. `pnpm dev:transit` on http://127.0.0.1:8096; default: the gateway).
const transit = process.env.OWM_TRANSIT;
const transitPlan = process.env.OWM_TRANSIT_PLAN;
// Optional: a places service of your own (e.g. `PLACES_PORT=8092 pnpm dev:places`) instead
// of the one behind the gateway, e.g. OWM_PLACES=http://127.0.0.1:8092
const places = process.env.OWM_PLACES;

export default defineConfig({
  plugins: [react(), listAppFiles()],
  server: {
    port: 5173,
    proxy: {
      // before "/api" (the first matching prefix wins)
      ...(transitPlan || transit
        ? {
            "/api/transit/v6/plan": {
              target: transitPlan ?? gateway,
              ...(transitPlan
                ? { rewrite: (path: string) => path.replace(/^\/api\/transit\//, "/api/") }
                : {}),
            },
          }
        : {}),
      ...(transit
        ? {
            "/api/transit": {
              target: transit,
              rewrite: (path: string) => path.replace(/^\/api\/transit\//, "/api/"),
            },
          }
        : {}),
      ...(places
        ? {
            "/api/places": {
              target: places,
              rewrite: (path: string) => path.replace(/^\/api\/places/, ""),
            },
          }
        : {}),
      "/api": gateway,
      "/tiles": gateway,
      "/map-assets": gateway,
    },
  },
  build: {
    target: "es2022",
    // No public source maps (they'd double the download size of a deployment). Use
    // `vite build --sourcemap` locally when debugging a production build.
    sourcemap: false,
    rolldownOptions: {
      output: {
        // The libraries change less often than the app: their own files stay cached across
        // releases, and they download in parallel with the app's code.
        codeSplitting: {
          groups: [
            // its JavaScript only: with its CSS in the group, the stylesheet import made the
            // app's first chunk depend on the library's (loaded later, see src/map/gl.ts)
            { name: "maplibre", test: /node_modules[\\/].*maplibre-gl[\\/].*\.m?js$/ },
            { name: "react", test: /node_modules[\\/].*[\\/](react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
});
