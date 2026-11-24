import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development all backend requests go to the local gateway started with
// `pnpm infra:up` (see infra/docker-compose.yml). Override with OWM_GATEWAY.
const gateway = process.env.OWM_GATEWAY ?? "http://127.0.0.1:8080";
// Public transport goes through the gateway too (it only lets the endpoints the app uses
// through). Set OWM_TRANSIT to talk to a MOTIS directly, e.g. http://127.0.0.1:8095.
const transit = process.env.OWM_TRANSIT;
// Optional: a places service of your own (e.g. `PLACES_PORT=8092 pnpm dev:places`) instead
// of the one behind the gateway, e.g. OWM_PLACES=http://127.0.0.1:8092
const places = process.env.OWM_PLACES;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // before "/api" (the first matching prefix wins)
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
  },
});
