import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { rolldown } from "rolldown";

export const REPO = resolve(import.meta.dirname, "../../../..");
/** Built programs, by what is in them. */
export const CACHE = join(REPO, "packages/bottle/.cache");

/** A program of ours as one ES module: its dependencies in it, Node's modules imported. */
export interface Program {
  entry: string;
  code: string;
  /** Changes when the code does. */
  id: string;
}

const REPLACED = new Set(["@hono/node-server"]);
const isBuiltin = (id: string) => id.startsWith("node:") || builtinModules.includes(id);

/** Replaces text in a source file while it is bundled: a past bug put back (backtest). */
export type Patch = (file: string, source: string) => string;

const built = new Map<string, Promise<Program>>();

/**
 * Bundles a service's entry file as it is in the checkout. Kept in memory and on disk with the
 * files it was made from: a later run only compares those (a few ms).
 */
export function program(entry: string, patch?: { name: string; apply: Patch }): Promise<Program> {
  const key = `${entry}|${patch?.name ?? ""}`;
  let program = built.get(key);
  if (!program) {
    program = build(resolve(REPO, entry), patch);
    built.set(key, program);
  }
  return program;
}

/** Installed packages change with the lockfile only: thousands of files needn't be read. */
let lockfile: string | undefined;
export function shaOf(path: string, patch?: { apply: Patch }): string {
  if (path.includes("/node_modules/")) {
    lockfile ??= createHash("sha1")
      .update(readFileSync(join(REPO, "pnpm-lock.yaml")))
      .digest("hex");
    return lockfile;
  }
  if (!existsSync(path)) return "";
  const source = readFileSync(path, "utf8");
  return createHash("sha1")
    .update(patch ? patch.apply(path, source) : source)
    .digest("hex");
}

async function build(entry: string, patch?: { name: string; apply: Patch }): Promise<Program> {
  const name = createHash("sha1")
    .update(`${entry}|${shaOf(import.meta.filename)}|${patch?.name ?? ""}`)
    .digest("hex")
    .slice(0, 12);
  const file = join(CACHE, `${name}.json`);
  const sha = (path: string) => shaOf(path, patch);
  if (existsSync(file)) {
    const kept = JSON.parse(readFileSync(file, "utf8")) as Program & {
      from: Record<string, string>;
    };
    if (Object.entries(kept.from).every(([path, was]) => sha(path) === was))
      return { entry, code: kept.code, id: kept.id };
  }
  const sources = new Set<string>();
  const bundle = await rolldown({
    input: entry,
    platform: "node",
    external: (id) => isBuiltin(id) || REPLACED.has(id),
    logLevel: "silent",
    plugins: [
      {
        name: "bottle",
        load(id) {
          const path = id.split("?")[0] as string;
          if (!path.startsWith("/") || !existsSync(path)) return null;
          sources.add(path);
          let source = readFileSync(path, "utf8");
          if (patch) source = patch.apply(path, source);
          // where a file lies must survive the bundling (`new Worker(new URL(…))`)
          return source
            .replaceAll("import.meta.url", JSON.stringify(pathToFileURL(path).href))
            .replaceAll("import.meta.dirname", JSON.stringify(resolve(path, "..")));
        },
      },
    ],
  });
  const { output } = await bundle.generate({ format: "esm", codeSplitting: false });
  await bundle.close();
  const code = output[0].code;
  const id = createHash("sha1").update(code).digest("hex").slice(0, 12);
  const from = Object.fromEntries([...sources].sort().map((path) => [path, sha(path)]));
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(`${file}.${process.pid}`, JSON.stringify({ entry, code, id, from }));
  renameSync(`${file}.${process.pid}`, file);
  return { entry, code, id };
}
