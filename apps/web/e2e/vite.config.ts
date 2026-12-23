import { defineConfig, mergeConfig } from "vite";
import web from "../vite.config.ts";

// Keep the map hooks, lazy imports and service worker behavior of the dev server, but with the
// React that users get: with its development build the page's main thread does half as much
// again (the app tests in src/ run with that one and StrictMode's checks).
// The marker lets the tests tell this build from a production deployment.

// Without the source's whitespace, which Chrome would read again in every test, in the page and
// in each worker. Names stay, for the stack traces.
const output = {
  minify: { mangle: false, compress: false, codegen: { removeWhitespace: true } },
};

export default mergeConfig(
  web,
  defineConfig({
    define: { "import.meta.env.DEV": "true", "import.meta.env.PROD": "false" },
    build: {
      minify: false,
      reportCompressedSize: false,
      rolldownOptions: { output },
    },
    worker: { rolldownOptions: { output } },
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
