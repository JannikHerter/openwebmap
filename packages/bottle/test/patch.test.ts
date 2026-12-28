import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { fromDiff } from "../src/patch.ts";
import { REPO } from "../src/sim/bundle.ts";

const dir = mkdtempSync(join(tmpdir(), "bottle-patch-test-"));
afterAll(() => rmSync(dir, { recursive: true }));

const diffOf = (file: string, from: string, to: string) => {
  const path = join(dir, "a.patch");
  writeFileSync(path, `--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-${from}\n+${to}\n`);
  return path;
};

test("a patch changes what a run reads, not the checkout", () => {
  const { apply } = fromDiff(diffOf("CLAUDE.md", "@AGENTS.md", "@OTHER.md"));
  expect(apply(join(REPO, "CLAUDE.md"), "@AGENTS.md\n")).toBe("@OTHER.md\n");
  expect(apply(join(REPO, "README.md"), "as it was")).toBe("as it was");
});

test("a patch stays inside the repository", () => {
  for (const file of ["../outside.txt", "apps/../../outside.txt", `../${basename(REPO)}/CLAUDE.md`])
    expect(() => fromDiff(diffOf(file, "a", "b")), file).toThrow("leaves the repository");
});
