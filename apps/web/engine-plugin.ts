import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const engine = fileURLToPath(new URL("../../engine", import.meta.url));
const folder = fileURLToPath(new URL("src/engine", import.meta.url));

/**
 * Has `src/engine/*.wasm`, the logic shared with the Android app and the routing engine, built from this checkout's
 * Rust code (engine/build.sh) before Vite or Vitest looks for it. Nothing is compiled unless that code
 * has changed. While the dev server runs, a change of it reloads the page.
 */
export function engineWasm(): Plugin {
  const build = () => {
    // The gateway's image builds it in a stage of its own and has no Rust code here.
    if (existsSync(join(engine, "build.sh")))
      execFileSync(join(engine, "build.sh"), ["wasm", folder], {
        stdio: ["ignore", "inherit", "inherit"],
      });
  };
  return {
    name: "owm-engine-wasm",
    enforce: "pre",
    config: build,
    configureServer({ watcher, config }) {
      const sources = join(engine, "crates");
      watcher.add(sources);
      watcher.on("change", (file) => {
        if (!file.startsWith(sources)) return;
        try {
          build(); // (a new module reloads the page, as any other changed file)
        } catch {
          config.logger.error("engine: the build failed, the page keeps the last one");
        }
      });
    },
    // Tests get it without a server.
    load(id) {
      const name = /\/src\/engine\/(\w+\.wasm)\?url$/.exec(id)?.[1];
      if (!process.env.VITEST || !name) return undefined;
      const file = readFileSync(join(folder, name));
      return `export default "data:application/wasm;base64,${file.toString("base64")}"`;
    },
  };
}
