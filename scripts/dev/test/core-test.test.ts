import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

const main = "app/src/main/java/org/openwebmap/app/core";
const tests = "app/src/test/java/org/openwebmap/app";
const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A checkout with one class of core/ and its test, and stand-ins for the JDK's tools. */
function checkout(java: string) {
  const repository = mkdtempSync(join(tmpdir(), "owm-core-"));
  folders.push(repository);
  const root = join(repository, "apps/android");
  // (the shared logic in Rust: nothing to build)
  mkdirSync(join(repository, "engine"));
  writeFileSync(join(repository, "engine/build.sh"), "#!/bin/bash\n", { mode: 0o755 });
  execFileSync("git", ["init", "-q", root]);
  for (const dir of ["scripts", "gradle", main, `${tests}/core`, `${tests}/testing`]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  const write = (file: string, text: string) => writeFileSync(join(root, file), text);
  for (const file of ["core-test.sh", "core-test"]) {
    cpSync(
      new URL(`../../../apps/android/scripts/${file}`, import.meta.url),
      join(root, "scripts", file),
      {
        recursive: true,
      },
    );
  }
  write(`${main}/Example.kt`, "class Example");
  write(
    `${tests}/core/ExampleTest.kt`,
    "package example\n@Test fun first() {}\n@Test fun second() {}\n",
  );
  write(
    "gradle/libs.versions.toml",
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
  stub("javac", ":");
  stub("jar", ': >"$2"');
  stub("java", `case "$*" in *-version) exit 0 ;; esac\n${java}`);
  const run = (env: Record<string, string>, ...args: string[]) =>
    execFileSync("bash", ["scripts/core-test.sh", ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${root}:${process.env.PATH}`,
        GRADLE_USER_HOME: root,
        // The compiler's cleanup scans TMPDIR. Keep other worktrees' files out of the recording.
        TMPDIR: root,
        OWM_HEAVY_LOCKED: "1",
        OWM_CORE_TEST_FULL: "",
        ...env,
      },
    });
  return { root, write, run };
}

it("a temporary checkout change during compilation cannot enter the shared classes", () => {
  // Hide the second test only while reading the compiler inputs. The fake class lists the tests.
  const { root, run } = checkout(`case "$*" in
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
  esac`);
  const env = { CI: "true", SOURCE: join(root, tests, "core/ExampleTest.kt") };
  const first = run(env, "ExampleTest");
  const cached = run(env, "ExampleTest");
  expect(cached).toContain("reusing compiled Kotlin");
  expect(first).toContain("@Test fun second()");
  expect(cached).toContain("@Test fun second()");
});

function incrementalCheckout() {
  // A line per source as its class, new ones only for the changed sources when it continues.
  const workspace = checkout(`case "$*" in
    *JUnitCore*)
      while [[ $1 != -cp ]]; do shift; done
      sort "\${2%%:*}" ;;
    *CoreCompile*)
      while [[ $1 != CoreCompile ]]; do shift; done
      cd "$2"
      list=sources
      : > classes
      if [[ -d seed ]]; then
        list=changed
        grep -vFf <(cat changed removed) seed/classes.jar > classes || true
      fi
      # A class ends at the newline even when the source has none.
      while read -r f; do awk -v file="./$f:" '{ print file $0 }' "$f"; done < $list >> classes
      mv classes state/classes.jar
      : > state/ic.zip
      [[ \${BROKEN:-} != 1 || ! -d seed ]] || exit 2
      ! grep -rq "syntax error" app || exit 1 ;;
    *) exit 1 ;;
  esac`);
  const filler = "// a line that makes this file the bigger one\n".repeat(100);
  workspace.write(`${main}/Filler.kt`, filler);
  const run = (extra = {}) => workspace.run({ CI: "", ...extra });
  const first = run();
  const expectOriginal = () => {
    workspace.write(`${main}/Example.kt`, "class Example");
    const back = run();
    expect(back).toContain("reusing compiled Kotlin");
    expect(back.slice(back.indexOf("./"))).toBe(first.slice(first.indexOf("./")));
  };
  return { ...workspace, filler, first, run, expectOriginal };
}

it("continues from the closest classes when adding, editing and removing files", () => {
  const { root, write, run, filler, first, expectOriginal } = incrementalCheckout();
  expect(first).toContain("compiling 2 files of core/");

  // another version of the big file: far from what follows
  write(`${main}/Filler.kt`, `${filler}// other\n`);
  run();
  write(`${main}/Filler.kt`, filler);

  // an edit, a new and a removed file
  write(`${main}/Example.kt`, `class Edited ${"// long".repeat(300)}`);
  write(`${main}/New.kt`, "class New");
  const edited = run();
  expect(edited).toContain("compiling 2 changed and 0 removed files");
  expect(edited).toContain("Example.kt:class Edited");
  expect(edited).not.toContain("// other");
  unlinkSync(join(root, main, "New.kt"));
  const removed = run();
  expect(removed).toContain("compiling 0 changed and 1 removed files");
  expect(removed).not.toContain("class New");
  expect(removed).toContain("Example.kt:class Edited");
  expectOriginal();
});

it("discards syntax errors and compiles from scratch if the incremental compiler breaks", () => {
  const { write, run, expectOriginal } = incrementalCheckout();
  write(`${main}/Example.kt`, "syntax error");
  expect(() => run()).toThrow(/compile failed/);
  expect(() => run()).toThrow(/compile failed/);
  expectOriginal();

  // an incremental compiler that breaks (not: finds errors) is followed by a full compile
  write(`${main}/Example.kt`, "class Last");
  const broken = run({ BROKEN: "1" });
  expect(broken).toContain("compiling 1 changed and 0 removed files");
  expect(broken).toContain("compiling 2 files of core/");
  expect(broken).toContain("Example.kt:class Last");
});
