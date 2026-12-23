/** Local cache shared by the worktrees of one clone. Only successful, identical jobs share. */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

export function cacheDir(cwd = root) {
  return join(
    git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir").trim(),
    "owm-cache",
  );
}

// Read the working files, including untracked edits. A commit or an index hash would
// incorrectly share results between two agents editing the same base.
export function fingerprint(paths: string[], cwd = root): string {
  const files = git(
    cwd,
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "pnpm-lock.yaml",
    "package.json",
    "pnpm-workspace.yaml",
    "tsconfig.base.json",
    "vitest.config.ts",
    "scripts/dev/cache.ts",
    ...paths,
  )
    .split("\0")
    .filter(Boolean);
  files.push("node_modules/.pnpm/lock.yaml");
  for (const dir of [".", ...paths]) {
    for (const name of [
      ".env",
      ".env.local",
      ".env.test",
      ".env.test.local",
      ".env.e2e",
      ".env.e2e.local",
    ]) {
      files.push(join(dir, name));
    }
  }
  const hash = createHash("sha256");
  hash.update(
    JSON.stringify([
      process.version,
      process.platform,
      process.arch,
      process.env.NODE_OPTIONS,
      process.env.NODE_ENV,
      process.env.TZ,
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      Object.entries(process.env)
        .filter(([k]) => k.startsWith("VITE_"))
        .sort(),
    ]),
  );
  for (const file of [...new Set(files)].sort()) {
    const path = join(cwd, file);
    if (!existsSync(path)) continue; // deleted since the last commit
    const stat = statSync(path);
    hash.update(JSON.stringify([file, stat.mode & 0o111, stat.size]));
    hash.update(readFileSync(path));
  }
  return hash.digest("hex");
}

/**
 * How long an output stays after its last use. Longer than any job that uses one (90 min), but
 * not for days: the web app's test bundle takes a second to build and has 90 files, and 40
 * agents' edits made tens of thousands of files in a week.
 */
const KEEP_MS = 6 * 3600_000;

// flock on an inherited descriptor stays held by this process until close, even if a
// different worktree is waiting for the same key. Other keys can build concurrently.
export function cached(dir: string, key: () => string, build: (out: string) => void): string {
  mkdirSync(dir, { recursive: true });
  const id = key();
  const entry = join(dir, id);
  const fd = openSync(join(dir, `${id}.lock`), "a");
  try {
    const stdio = ["ignore", "inherit", "inherit", fd] as const;
    const locked = spawnSync("flock", ["-n", "3"], { stdio: [...stdio] }).status === 0;
    if (!locked) execFileSync("flock", ["3"], { stdio: [...stdio] });
    if (existsSync(entry)) {
      if (!locked && key() !== id) throw new Error("Inputs changed while waiting. Run again.");
      const now = new Date();
      utimesSync(entry, now, now);
      console.log("Reused", entry.split("/").slice(-2).join("/").slice(0, 24));
      return entry;
    }
    const tmp = mkdtempSync(join(dir, ".building-"));
    try {
      build(tmp);
      if (key() !== id) throw new Error("Inputs changed during verification. Run again.");
      renameSync(tmp, entry);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    // Discard outputs nobody used lately (KEEP_MS) on a miss. Keep lock files so waiters always
    // lock the same inode.
    for (const name of readdirSync(dir)) {
      // (the folders with a dot: what killed runs left)
      if (!/^([a-f0-9]{64}$|\.(building|removing)-)/.test(name)) continue;
      const path = join(dir, name);
      const modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
      if (!modified || Date.now() - modified <= KEEP_MS) continue;
      // Renamed first: if this is cut off halfway, the rest doesn't pass for an output.
      const gone = join(dir, `.removing-${process.pid}-${name.slice(-64)}`);
      try {
        renameSync(path, gone);
      } catch {
        continue; // another process was faster
      }
      rmSync(gone, { recursive: true, force: true });
    }
    return entry;
  } finally {
    closeSync(fd);
  }
}
