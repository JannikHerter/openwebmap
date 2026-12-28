import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { type Patch, REPO } from "./sim/bundle.ts";

/** A change of our services' code for one run, without touching the checkout. */
export interface NamedPatch {
  name: string;
  apply: Patch;
}

const hash = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 10);

/** One piece of text in one file replaced: a fault planted by hand. */
export function planted(file: string, from: string, to: string): NamedPatch {
  const path = join(REPO, file);
  if (readFileSync(path, "utf8").split(from).length !== 2)
    throw new Error(`${file} doesn't have this once: ${from}`);
  return {
    name: hash(`${file}|${from}|${to}`),
    apply: (at, source) => (at === path ? source.replace(from, () => to) : source),
  };
}

/** A patch as `git diff` writes it: a past bug put back. */
export function fromDiff(diffFile: string): NamedPatch {
  const diff = readFileSync(diffFile, "utf8");
  const files = [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1] as string);
  const before = [...diff.matchAll(/^--- a\/(.+)$/gm)].map((m) => m[1] as string);
  const dir = mkdtempSync(join(tmpdir(), "bottle-patch-"));
  try {
    for (const file of new Set([...before, ...files])) {
      if (relative(REPO, join(REPO, file)).startsWith(".."))
        throw new Error(`${diffFile} leaves the repository: ${file}`);
      if (!existsSync(join(REPO, file))) continue;
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), readFileSync(join(REPO, file)));
    }
    // (a folder without a repository, whatever lies above it)
    execFileSync("git", ["apply", resolve(diffFile)], {
      cwd: dir,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) },
    });
    const now = new Map(
      files
        .filter((file) => existsSync(join(dir, file)))
        .map((file) => [file, readFileSync(join(dir, file), "utf8")]),
    );
    return { name: hash(diff), apply: (at, source) => now.get(relative(REPO, at)) ?? source };
  } finally {
    rmSync(dir, { recursive: true });
  }
}
