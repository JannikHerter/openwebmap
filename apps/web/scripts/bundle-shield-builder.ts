/**
 * Bundles scripts/build-shield-tiles.ts with its dependencies into one file that runs on a
 * plain Node, for hosts without this checkout's node_modules: remote-build.sh sends it to the
 * serve host, where scripts/data/build-shields.sh runs it in a Node container.
 *
 *   node scripts/bundle-shield-builder.ts [out.mjs]   (default: scripts/build-shield-tiles.bundle.mjs)
 */
import { basename, dirname, resolve } from "node:path";
import { build } from "vite";

const here = dirname(new URL(import.meta.url).pathname);
const out = resolve(process.argv[2] ?? `${here}/build-shield-tiles.bundle.mjs`);
await build({
  configFile: false,
  root: resolve(here, ".."),
  publicDir: false,
  logLevel: "warn",
  ssr: { noExternal: true, target: "node" },
  build: {
    ssr: `${here}/build-shield-tiles.ts`,
    outDir: dirname(out),
    emptyOutDir: false,
    minify: false,
    target: "node24",
    rollupOptions: { output: { entryFileNames: basename(out), codeSplitting: false } },
  },
});
console.error(`==> ${out}`);
