/** Production builds of the web app, kept by what goes into them and shared by all worktrees. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { cacheDir, cached } from "../../../../scripts/dev/cache.ts";
import { sha } from "./recording.ts";

const root = resolve(import.meta.dirname, "../../../..");
export const cache = cacheDir(root);
const INPUTS = [
  "apps/web",
  "engine",
  "packages/shared",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
];

const git = (args: string[], env = {}) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
  }).trim();

/** This checkout's files as a git tree, uncommitted and untracked ones included. */
function workingTree(): string {
  const dir = mkdtempSync(join(cache, ".index-"));
  try {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    git(["read-tree", "HEAD"], env);
    git(["add", "-A", "--", ...INPUTS], env);
    return git(["write-tree"], env);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

/** Vite's own configuration files, which git ignores. */
const envFiles = () =>
  readdirSync(join(root, "apps/web"))
    .filter((name) => name.startsWith(".env"))
    .map((name) => [name, readFileSync(join(root, "apps/web", name), "utf8")]);

/** What this checkout is built with, which after a pull isn't yet what the lockfile says. */
const installed = () => readFileSync(join(root, "node_modules/.pnpm/lock.yaml"), "utf8");

function build(tree: string, local: boolean, make: (out: string) => void): string {
  const key = () =>
    sha(
      JSON.stringify([
        process.version,
        Object.entries(process.env)
          .filter(([name]) => /^(VITE_|NODE_ENV$)/.test(name))
          .sort(),
        local ? [envFiles(), installed()] : [],
        git(["ls-tree", "-r", tree, "--", ...INPUTS])
          .split("\n")
          // not part of a build
          .filter((line) => !/\tapps\/web\/(e2e|scripts)\/|\.test\.tsx?$/.test(line)),
      ]),
    );
  return cached(join(cache, "speed-builds"), key, make);
}

const run = (command: string, args: string[], cwd: string) =>
  execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
const vite = (checkout: string, out: string) =>
  run(
    "pnpm",
    [
      "--filter",
      "@openwebmap/web",
      "exec",
      "vite",
      "build",
      "--outDir",
      out,
      "--emptyOutDir",
      "--logLevel",
      "error",
    ],
    checkout,
  );

/** The folder of a build: of this checkout, of a commit, or one that is there already. */
export function buildOf(
  what: string | undefined,
  path: (name: string) => string,
): { name: string; dist: string } {
  if (what && existsSync(join(path(what), "index.html"))) return { name: what, dist: path(what) };
  if (!what)
    return { name: "this checkout", dist: build(workingTree(), true, (out) => vite(root, out)) };
  const commit = git(["rev-parse", "--verify", `${what}^{commit}`]);
  const dist = build(commit, false, (out) => {
    // a checkout of its own: its dependencies may be other ones than here
    const checkout = join(out, "..", `.checkout-${process.pid}`);
    // left by a run that was killed
    for (const name of readdirSync(join(out, "..")))
      if (name.startsWith(".checkout-") && !existsSync(`/proc/${name.slice(10)}`))
        git(["worktree", "remove", "--force", join(out, "..", name)]);
    try {
      git(["worktree", "add", "--detach", "--force", checkout, commit]);
      run(
        "pnpm",
        ["install", "--frozen-lockfile", "--prefer-offline", "--filter", "@openwebmap/web..."],
        checkout,
      );
      vite(checkout, out);
    } finally {
      git(["worktree", "remove", "--force", checkout]);
    }
  });
  return { name: git(["log", "-1", "--format=%h %s", commit]).slice(0, 72), dist };
}

export const mergeBase = () => git(["merge-base", "origin/main", "HEAD"]);

/** The same for two builds with the same files. */
export function contentHash(dist: string): string {
  const hash = createHash("sha256");
  for (const name of (readdirSync(dist, { recursive: true }) as string[]).sort())
    if (statSync(join(dist, name)).isFile())
      hash.update(`${name}\0${sha(readFileSync(join(dist, name)))}\0`);
  return hash.digest("hex");
}
