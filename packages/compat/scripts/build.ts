/**
 * Builds the compatibility layer into dist/:
 *
 *   maps.js            the script a site includes. Classic, not a module, so that `google.maps` is
 *                      there for the inline script right after it
 *   engine-<hash>.js   MapLibre and our style, loaded behind it; and its worker
 *
 *   node scripts/build.ts [--mode eval] [--only core|engine] [--sizes]
 *
 * `--only core` takes under a second and uses the engine built before.
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { brotliCompressSync } from "node:zlib";
import { build, type Rolldown } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "production" },
    only: { type: "string" },
    sizes: { type: "boolean", default: false },
  },
});
const { mode } = values;
/** Which engine file belongs to this build. */
const named = join(dist, "engine.json");

const shared = {
  root,
  configFile: false as const,
  logLevel: "warn" as const,
  mode,
  publicDir: false as const,
};

async function buildEngine() {
  rmSync(dist, { recursive: true, force: true });
  const engine = (await build({
    ...shared,
    base: "./",
    // the stylesheet goes into the module: another site loads one file less
    plugins: [inlineCss(), withoutAppTexts()],
    worker: {
      format: "es",
      rolldownOptions: { output: { entryFileNames: "worker-[hash].js" } },
    },
    build: {
      outDir: dist,
      target: "es2022",
      emptyOutDir: false,
      assetsInlineLimit: 0,
      rolldownOptions: {
        input: { engine: join(root, "src/engine/maplibre.ts") },
        preserveEntrySignatures: "strict",
        output: {
          entryFileNames: "[name]-[hash].js",
          chunkFileNames: "[name]-[hash].js",
          assetFileNames: "[name]-[hash][extname]",
        },
      },
    },
  })) as Rolldown.RolldownOutput;
  const entry = engine.output.find((o) => o.type === "chunk" && o.isEntry);
  if (!entry) throw new Error("the engine's file is missing");
  writeFileSync(named, JSON.stringify({ file: entry.fileName }));
}

async function buildCore() {
  const { file } = JSON.parse(readFileSync(named, "utf8")) as { file: string };

  await build({
    ...shared,
    define: { __ENGINE__: JSON.stringify(file) },
    build: {
      outDir: dist,
      emptyOutDir: false,
      target: "es2022",
      lib: {
        entry: join(root, "src/index.ts"),
        formats: ["iife"],
        name: "owmCompat",
        fileName: () => "maps.js",
      },
    },
  });
}

if (values.only !== "core" || !existsSync(named)) await buildEngine();
if (values.only !== "engine") await buildCore();

// (for the service that hands them out, apps/platform; not while developing)
if (mode === "production")
  for (const file of readdirSync(dist).filter((f) => f.endsWith(".js")))
    writeFileSync(join(dist, `${file}.br`), brotliCompressSync(readFileSync(join(dist, file))));

if (values.sizes)
  for (const file of readdirSync(dist)) {
    const path = join(dist, file);
    if (!statSync(path).isFile()) continue;
    const raw = readFileSync(path);
    console.log(
      `${file}  ${(raw.length / 1000).toFixed(0)} kB, ${(brotliCompressSync(raw).length / 1000).toFixed(1)} kB br`,
    );
  }

/** The app's texts in 13 languages stay out: about 30 kB for each visitor. */
function withoutAppTexts() {
  return {
    name: "owm-without-app-texts",
    enforce: "pre" as const,
    resolveId: (id: string) =>
      id.endsWith("/lib/i18n.ts") ? join(root, "src/engine/i18n.ts") : undefined,
  };
}

/** Both ask for their notice in what is handed out (the worker's file brings its own). */
function licences(): string {
  const read = (path: string) => readFileSync(join(root, path), "utf8").replaceAll("*/", "* /");
  return `/*! MapLibre GL JS\n${read("node_modules/maplibre-gl/LICENSE.txt")}\n*/\n/*! PMTiles (github.com/protomaps/PMTiles)\n${read("scripts/pmtiles-license.txt")}\n*/`;
}

function inlineCss() {
  return {
    name: "owm-inline-css",
    enforce: "post" as const,
    generateBundle(_: unknown, bundle: Rolldown.OutputBundle) {
      const css = Object.values(bundle).filter((f) => f.fileName.endsWith(".css"));
      const text = css.map((f) => (f.type === "asset" ? String(f.source) : "")).join("");
      for (const f of css) delete bundle[f.fileName];
      for (const f of Object.values(bundle))
        if (f.type === "chunk" && f.isEntry && f.name === "engine")
          f.code = `${licences()}\n{const s=document.createElement("style");s.textContent=${JSON.stringify(text)};document.head.prepend(s)}\n${f.code}`;
    },
  };
}
