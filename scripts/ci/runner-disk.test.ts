// scripts/ci/runner-disk.sh: when the unpacked timetables get a compressed disk, and how big.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const path = join(import.meta.dirname, "runner-disk.sh");
// only the function: the script itself deletes the machine's SDKs
const fn = readFileSync(path, "utf8").match(/^room\(\) \{[^\n]*\n[\s\S]*?\n\}\n/m)?.[0] ?? "";
const room = (text: number, free: number) =>
  execFileSync("bash", ["-euc", `${fn}room "$1" "$2"`, "_", `${text}`, `${free}`], {
    encoding: "utf8",
  }).trim();

it("unpacks onto the plain disk, a compressed one, or not at all", () => {
  // four countries, then all of Europe with the swap file: before and after deleting the SDKs
  expect(room(12, 51)).toBe("fits");
  expect(room(58, 51)).toBe("23");
  expect(room(58, 76)).toBe("48");
  // too small for the result, or for the compressed text next to it
  expect(room(58, 25)).toBe("");
  expect(room(58, 36)).toBe("");
});

it("does nothing outside a GitHub-hosted runner", () => {
  const env = { PATH: process.env.PATH, GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" };
  const run = spawnSync("bash", [path], { env, encoding: "utf8" });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("only for a GitHub-hosted runner");
});
