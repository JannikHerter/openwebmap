import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { build, type Plugin } from "vite";
import { compactDictionaries } from "../../../../apps/web/dictionaries.ts";
import { CACHE, type Patch, type Program, REPO, shaOf } from "./bundle.ts";

const WEB = join(REPO, "apps/web");

/**
 * The web app as one module: its own `main.tsx`, built as for production, with the map replaced
 * by the app tests' stand-in (apps/web/src/test/fakeMap.ts) and without styles. Kept on disk
 * with the files it was made from, as `program` does.
 */
export function webProgram(patch?: { name: string; apply: Patch }): Promise<Program> {
  const key = patch?.name ?? "";
  let program = built.get(key);
  if (!program) {
    program = make(patch);
    built.set(key, program);
  }
  return program;
}

const built = new Map<string, Promise<Program>>();

async function make(patch?: { name: string; apply: Patch }): Promise<Program> {
  const name = createHash("sha1")
    .update(`web|${patch?.name ?? ""}`)
    .digest("hex")
    .slice(0, 12);
  const file = join(CACHE, `web-${name}.json`);
  const sha = (path: string) => shaOf(path, patch);
  if (existsSync(file)) {
    const kept = JSON.parse(readFileSync(file, "utf8")) as Program & {
      from: Record<string, string>;
    };
    if (Object.entries(kept.from).every(([path, was]) => sha(path) === was))
      return { entry: "apps/web", code: kept.code, id: kept.id };
  }
  const sources = new Set<string>();
  const inTheBottle: Plugin = {
    name: "bottle",
    enforce: "pre",
    resolveId(source) {
      if (source === "maplibre-gl") return "\0bottle:map";
      if (/\?worker/.test(source)) return "\0bottle:worker";
      if (/\.css$/.test(source)) return "\0bottle:styles";
      return null;
    },
    load(id) {
      if (id === "\0bottle:map")
        return `import { FakeMap, fakeMapLibre } from ${JSON.stringify(join(WEB, "src/test/fakeMap.ts"))};
FakeMap.made = globalThis.__maps = [];
export const { ${MAP_NAMES.join(", ")} } = fakeMapLibre;
export default fakeMapLibre;`;
      if (id === "\0bottle:worker") return `export default "/worker.js";`;
      if (id === "\0bottle:styles") return "";
      const path = id.split("?")[0] as string;
      if (!path.startsWith("/") || !existsSync(path)) return null;
      sources.add(path);
      if (!patch || id.includes("?") || path.includes("/node_modules/")) return null;
      const source = readFileSync(path, "utf8");
      const patched = patch.apply(path, source);
      return patched === source ? null : patched;
    },
  };
  const result = await build({
    configFile: false,
    root: WEB,
    logLevel: "error",
    plugins: [inTheBottle, react(), compactDictionaries()],
    json: { namedExports: false, stringify: true },
    build: {
      write: false,
      target: "esnext",
      minify: false,
      modulePreload: false,
      rolldownOptions: {
        input: join(WEB, "src/main.tsx"),
        output: { format: "es", codeSplitting: false },
      },
    },
  });
  const [output] = [result].flat() as Array<{ output: Array<{ type: string; code?: string }> }>;
  const code = output?.output.find((o) => o.type === "chunk")?.code;
  if (!code) throw new Error("the web app's bundle is empty");
  const id = createHash("sha1").update(code).digest("hex").slice(0, 12);
  const from = Object.fromEntries([...sources].sort().map((path) => [path, sha(path)]));
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(`${file}.${process.pid}`, JSON.stringify({ entry: "apps/web", code, id, from }));
  renameSync(`${file}.${process.pid}`, file);
  return { entry: "apps/web", code, id };
}

const MAP_NAMES = [
  "Map",
  "Marker",
  "Popup",
  "LngLat",
  "LngLatBounds",
  "ScaleControl",
  "NavigationControl",
  "GeolocateControl",
  "AttributionControl",
  "MapMouseEvent",
  "MercatorCoordinate",
  "addProtocol",
  "removeProtocol",
  "setWorkerUrl",
  "setWorkerCount",
  "getWorkerCount",
  "setMaxParallelImageRequests",
  "getGlobalDispatcher",
];
