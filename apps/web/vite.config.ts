import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development all backend requests go to the local gateway started with
// `pnpm infra:up` (see infra/docker-compose.yml). Override with OWM_GATEWAY.
const gateway = process.env.OWM_GATEWAY ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": gateway,
      "/tiles": gateway,
      "/assets": gateway,
    },
  },
  build: {
    target: "es2022",
    sourcemap: true,
  },
});
