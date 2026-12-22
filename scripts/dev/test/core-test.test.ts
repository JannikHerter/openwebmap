import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("a temporary checkout change during compilation cannot enter the shared Kotlin jar", () => {
  const root = mkdtempSync(join(tmpdir(), "owm-core-"));
  try {
    execFileSync("git", ["init", "-q", root]);
    const main = "app/src/main/java/org/openwebmap/app/core";
    const tests = "app/src/test/java/org/openwebmap/app";
    for (const dir of ["scripts", "gradle", main, `${tests}/core`, `${tests}/testing`]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    const script = "scripts/core-test.sh";
    copyFileSync(new URL(`../../../apps/android/${script}`, import.meta.url), join(root, script));
    writeFileSync(join(root, main, "Example.kt"), "class Example");
    const source = join(root, tests, "core/ExampleTest.kt");
    writeFileSync(source, "package example\n@Test fun first() {}\n@Test fun second() {}\n");
    writeFileSync(
      join(root, "gradle/libs.versions.toml"),
      ["kotlin", "kotlinxCoroutines", "kotlinxSerialization", "junit", "okhttp"]
        .map((key) => `${key} = "1"`)
        .join("\n"),
    );
    const stub = (name: string, body: string) =>
      writeFileSync(join(root, name), `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o755 });
    // Empty local jars and POMs. Keep real source discovery.
    stub(
      "find",
      'if [[ $1 == "$GRADLE_USER_HOME"/caches/* ]]; then echo /dev/null; else exec /usr/bin/find "$@"; fi',
    );
    // Hide the second test only while reading the compiler inputs. The fake jar lists the tests.
    stub(
      "java",
      `case "$*" in
      *-version) exit 0 ;;
      *JUnitCore*)
        while [[ $1 != -cp ]]; do shift; done
        cat "\${2%%:*}" ;;
      *K2JVMCompiler*)
        while [[ $1 != -d ]]; do shift; done
        mv "$SOURCE" "$SOURCE.saved"
        head -n 2 "$SOURCE.saved" > "$SOURCE"
        grep -h @Test "\${@:3}" > "$2"
        mv "$SOURCE.saved" "$SOURCE" ;;
      *) exit 1 ;;
    esac`,
    );
    const run = () =>
      execFileSync("bash", [script, "ExampleTest"], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${root}:${process.env.PATH}`,
          GRADLE_USER_HOME: root,
          SOURCE: source,
          OWM_HEAVY_LOCKED: "1",
        },
      });
    const first = run();
    const cached = run();
    expect(cached).toContain("reusing compiled Kotlin");
    expect(first).toContain("@Test fun second()");
    expect(cached).toContain("@Test fun second()");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
