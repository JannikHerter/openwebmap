import { defineConfig, mergeConfig } from "vite";
import web from "../vite.config.ts";

// Keep the map hooks, lazy imports and service worker behavior of the dev server.
// The marker lets the tests tell this build from a production deployment.
export default mergeConfig(
  web,
  defineConfig({
    build: { minify: false, reportCompressedSize: false },
    plugins: [
      {
        name: "owm-bundled-test",
        transformIndexHtml(html, ctx) {
          return ctx.path === "/index.html"
            ? html.replace("<head>", '<head><meta name="owm-e2e">')
            : html;
        },
      },
    ],
  }),
);
