// The transit smoke tests run import-transit.sh in a folder of their own, with copies of the
// scripts it needs. Without Docker, this shows that none is missing: the import gets as far as
// starting its container. (They run only when an import is tried, .github/workflows/transit-import.yml.)
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CI = resolve(import.meta.dirname, "../../ci");
let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-smoke-transit-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe.each(["smoke-transit-walks.py", "smoke-transit-ticketing.py"])("%s", (script) => {
  it("copies every file the import reads", { timeout: 60_000 }, () => {
    const calls = join(dir, "calls");
    writeFileSync(join(dir, "docker"), `#!/bin/sh\necho "$1" >>"${calls}"\nexit 97\n`, {
      mode: 0o755,
    });
    const r = spawnSync("python3", [join(CI, script)], {
      encoding: "utf8",
      env: { PATH: `${dir}:${process.env.PATH ?? ""}`, TMPDIR: dir, MOTIS_IMAGE: "none" },
    });
    expect(existsSync(calls) && readFileSync(calls, "utf8"), r.stderr).toContain("run\n");
  });
});
