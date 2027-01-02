/**
 * The Android terrain viewer already ships the two MapLibre ES modules, from
 * Maven. Apply the same hooks as Vite without a Node install in Android Studio
 * or another copy of MapLibre. Gradle copies untouched spans of each module,
 * in UTF-16 offsets (the same in JS and Kotlin), and inserts only our changes.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { diff } from "node:util";
import { build } from "vite";
import { roofWorker, shadeBuildings, WORKER_FILE } from "../maplibre-buildings.ts";
import { keepLabelDirections, MAPLIBRE_FILE } from "../maplibre-label-direction.ts";
import { light } from "../shading3d.ts";

const web = new URL("../", import.meta.url);
const file = new URL("../android/app/terrain.json", web);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function bundle(entry: string, name: string) {
  const built = await build({
    root: fileURLToPath(web),
    configFile: false,
    logLevel: "error",
    publicDir: false,
    build: {
      write: false,
      target: "es2022",
      minify: true,
      lib: { entry: fileURLToPath(new URL(entry, web)), name, formats: ["iife"] },
      rolldownOptions: { treeshake: { moduleSideEffects: false } },
    },
  });
  const result = Array.isArray(built) ? built[0] : built;
  if (
    !result ||
    !("output" in result) ||
    result.output.length !== 1 ||
    result.output[0]?.type !== "chunk"
  )
    throw Error("Expected one self-contained terrain module");
  return result.output[0].code;
}

function changes(input: string, patched: string, suffix: string) {
  // Split on statement boundaries, not lines: most of the distribution
  // is a single line. Coalesce successive reads and successive insertions.
  const chunks = (s: string) => s.split(/(?<=[;{}])/);
  const edits: ([number, number] | string)[] = [];
  let at = 0;
  for (const [op, text] of diff(chunks(input), chunks(patched))) {
    const prev = edits.at(-1);
    if (op === 0) {
      if (Array.isArray(prev) && prev[1] === at) prev[1] += text.length;
      else edits.push([at, at + text.length]);
    } else if (op === -1) {
      if (typeof prev === "string") edits[edits.length - 1] = prev + text;
      else edits.push(text);
    }
    if (op !== -1) at += text.length;
  }
  edits.push(suffix);
  const actual = edits.map((e) => (typeof e === "string" ? e : input.slice(...e))).join("");
  if (actual !== patched + suffix) throw Error("Terrain renderer patch did not round-trip");
  return { source: sha(input), result: sha(actual), edits };
}

export async function exportTerrain(check: boolean) {
  const renderer = readFileSync(MAPLIBRE_FILE, "utf8");
  const worker = readFileSync(WORKER_FILE, "utf8");
  // A terrain view always needs the shaders. Bundle them at export instead
  // of fetching an optional chunk from the network in the WebView.
  const patched = light(
    shadeBuildings(keepLabelDirections(renderer)).replace(
      /^import .* from "\/src\/map\/shading.ts";/,
      "const owmRegister=s=>s,owmReady=true;",
    ),
  );
  const geometry = roofWorker(worker).replace(
    'import("/models3d.ts")',
    "Promise.resolve(owmGeometry)",
  );
  if (patched.includes("/src/map/shading.ts") || geometry.includes("/models3d.ts"))
    throw Error("Unexpected terrain import");
  const ui = await bundle("src/map/buildings3d.ts", "owmBuildings");
  const meshes = await bundle("models3d.ts", "owmGeometry");
  const output = `${JSON.stringify({
    "maplibre-gl.mjs": changes(renderer, patched, `\n${ui}\nexport {owmBuildings};\n`),
    "maplibre-gl-worker.mjs": changes(worker, geometry, `\n${meshes}`),
  })}\n`;
  if (check) {
    if (readFileSync(file, "utf8") !== output)
      throw Error(
        "Stale Android terrain renderer. Run pnpm --filter @openwebmap/web export-native-style",
      );
  } else {
    writeFileSync(file, output);
    console.log(`wrote ${file.pathname} (${Math.round(output.length / 1024)} kB)`);
  }
}
if (import.meta.main) await exportTerrain(process.argv.includes("--check"));
