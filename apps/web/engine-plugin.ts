import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const engine = fileURLToPath(new URL("../../engine", import.meta.url));
const folder = fileURLToPath(new URL("src/engine", import.meta.url));

/**
 * Has `src/engine/core.wasm`, the logic shared with the Android app, built from this checkout's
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
      const sources = ["owm-core", "owm-ffi"].map((crate) => join(engine, "crates", crate, "src"));
      watcher.add(sources);
      watcher.on("change", (file) => {
        if (!sources.some((dir) => file.startsWith(dir))) return;
        try {
          build(); // (a new core.wasm reloads the page, as any other changed file)
        } catch {
          config.logger.error("engine: the build failed, the page keeps the last one");
        }
      });
    },
    // Tests get it without a server.
    load(id) {
      if (!process.env.VITEST || !id.endsWith("/core.wasm?url")) return undefined;
      const file = readFileSync(join(folder, "core.wasm"));
      return `export default "data:application/wasm;base64,${file.toString("base64")}"`;
    },
  };
}
