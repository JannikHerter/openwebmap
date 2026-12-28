// The notices of scripts/dev/lib/stack.sh with a stub `docker` and a small repository.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const LIB = resolve(import.meta.dirname, "../lib/stack.sh");
let tmp = "";

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "owm-stack-motis-"));
  const at = "2026-12-20T12:00:00Z";
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], {
      cwd: tmp,
      env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
    });
  mkdirSync(join(tmp, "scripts/data/transit-motis"), { recursive: true });
  mkdirSync(join(tmp, "scripts/dev"));
  mkdirSync(join(tmp, "apps/transit"), { recursive: true });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "what the stack runs");
  const runs = execFileSync("git", ["rev-parse", "HEAD"], { cwd: tmp, encoding: "utf8" }).trim();
  writeFileSync(join(tmp, "apps/transit/x.ts"), "x");
  writeFileSync(join(tmp, "scripts/data/transit-motis/nigiri.patch"), "x");
  git("add", "-A");
  git("commit", "-qm", "a patch");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(
    join(tmp, "docker"),
    `#!/bin/sh
case $1 in
  ps) case "$*" in *revision*) printf 'transit\\t${runs}\\n' ;; *) echo cid ;; esac ;;
  inspect) echo "$MOTIS_NAME sha256:x" ;;
  image) echo "$MOTIS_BUILT" ;;
esac
`,
  );
  chmodSync(join(tmp, "docker"), 0o755);
}, 60_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** What `call` says, asked from the folder the scripts are in, as stack-version.sh does. */
const notice = (name: string, built: string, call = "stack_motis_notice") =>
  execFileSync("bash", ["-c", `set -uo pipefail; . "${LIB}"; ${call} "${tmp}/scripts/dev" 2>&1`], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${tmp}:${process.env.PATH}`,
      MOTIS_NAME: name,
      MOTIS_BUILT: built,
    },
  });

it("says when our MOTIS build is older than main's patches", { timeout: 60_000 }, () => {
  const ours = "localhost/openwebmap-motis:2.11.4-mmap";
  expect(notice(ours, "2026-11-26T13:36:30.002183234Z")).toContain("the MOTIS image is");
  expect(notice(ours, "2026-12-21T00:00:00Z")).toBe("");
  // the upstream image never has them
  expect(notice("ghcr.io/motis-project/motis:2.11.4", "2026-10-21T12:20:34Z")).toBe("");
});

it("says when the stack is behind origin/main", { timeout: 60_000 }, () => {
  expect(notice("", "", "stack_notice")).toContain("1 newer commits change");
});
