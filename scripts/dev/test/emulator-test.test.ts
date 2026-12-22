import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = "apps/android/scripts/emulator-test.sh";
const image = "system-images/android-30/google_apis/x86_64";
let root: string;

const stub = (name: string, body: string) =>
  writeFileSync(join(root, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });

/** Gradle that builds, and whose connected test leaves these test cases. */
const gradle = (cases: string, status = 0) =>
  stub(
    "apps/android/gradlew",
    `echo "$ANDROID_SERIAL $*" >> "$ANDROID_HOME/gradle"
    [[ $* == *connectedDebugAndroidTest* ]] || exit 0
    dir="app/build/outputs/androidTest-results/connected/debug"
    mkdir -p "$dir"
    printf '%s\\n' '<testsuite>' '${cases}' '</testsuite>' > "$dir/TEST-phone(AVD) - 11.xml"
    exit ${status}`,
  );

const run = (...args: string[]) =>
  spawnSync("bash", [script, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
    env: {
      ...process.env,
      ANDROID_HOME: root,
      OWM_HEAVY_LOCKED: "1",
      CI: "",
      BASH_ENV: join(import.meta.dirname, "fake-clock.sh"),
    },
  });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-emulator-"));
  for (const dir of [
    "apps/android/scripts",
    "scripts/dev",
    "emulator",
    "platform-tools",
    "cmdline-tools/latest/bin",
    image,
  ]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  copyFileSync(new URL(`../../../${script}`, import.meta.url), join(root, script));
  // 5554 is another thread's; the console answers with the name of the emulator that runs
  stub(
    "platform-tools/adb",
    `[[ $* != *"emu avd name" ]] || { cat "$ANDROID_HOME/name"; printf 'OK\\r\\n'; exit; }
    printf 'emulator-5554\\tdevice\\nphone123\\tdevice\\n'`,
  );
  stub(
    "cmdline-tools/latest/bin/avdmanager",
    'mkdir -p "$ANDROID_AVD_HOME/$4.avd"; echo "hw.lcd.width = 1" > "$ANDROID_AVD_HOME/$4.avd/config.ini"',
  );
  stub(
    "emulator/emulator",
    `trap 'echo stopped > "$ANDROID_HOME/stopped"; exit' TERM
    cp "$ANDROID_AVD_HOME/$2.avd/config.ini" "$ANDROID_HOME/config.ini"
    printf '%s\\r\\n' "$2" > "$ANDROID_HOME/name"
    echo "$*" > "$ANDROID_HOME/started"
    while :; do sleep 0.1; done`,
  );
  stub(
    "scripts/dev/wait-device.sh",
    `[[ $1 == emulator-5556 ]] || exit 1
    until [[ -s "$ANDROID_HOME/started" ]]; do sleep 0.05; done`,
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("tests on an emulator of its own and throws it away", () => {
  gradle('<testcase name="a" />');
  const result = run("phone", "CarMapSurfaceTest#a");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("1 tests ran on the phone, 0 were skipped");
  expect(readFileSync(join(root, "started"), "utf8")).toMatch(
    /-avd owm-phone-\d+ -port 5556 -no-window/,
  );
  expect(readFileSync(join(root, "config.ini"), "utf8")).toMatch(/^hw\.lcd\.width=1080\n/);
  const calls = readFileSync(join(root, "gradle"), "utf8").trim().split("\n");
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatch(/^emulator-5556 .*class=org\.openwebmap\.app\.CarMapSurfaceTest#a$/);
  expect(existsSync(join(root, "stopped"))).toBe(true);
  expect(existsSync(join(root, "apps/android/app/build/emulator/avd"))).toBe(false);
}, 60_000);

it("fails when tests fail, and when none ran", () => {
  gradle('<testcase name="a" />', 42);
  expect(run("phone").status).toBe(42);
  gradle("");
  expect(run("phone").status).toBe(1);
  gradle('<testcase name="a"><skipped /></testcase>');
  const skipped = run("phone");
  expect(skipped.status).toBe(1);
  expect(skipped.stderr).toContain("No test ran");
}, 60_000);

it("never tests on an emulator that another thread started on its port", () => {
  gradle('<testcase name="a" />');
  stub(
    "scripts/dev/wait-device.sh",
    `until [[ -s "$ANDROID_HOME/started" ]]; do sleep 0.05; done
    echo OWM_Phone_API_30 > "$ANDROID_HOME/name"`,
  );
  const result = run("phone");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("The emulator did not start");
  expect(readFileSync(join(root, "gradle"), "utf8")).not.toContain("connected");
}, 60_000);

it("waits for the download of a missing image, and stops an emulator that ignores it", () => {
  gradle('<testcase name="a" />');
  rmSync(join(root, image), { recursive: true });
  // still downloading when Gradle is done
  stub(
    "cmdline-tools/latest/bin/sdkmanager",
    `until [[ -s "$ANDROID_HOME/gradle" ]]; do sleep 0.05; done
    echo "$*" > "$ANDROID_HOME/installed"`,
  );
  stub(
    "emulator/emulator",
    `trap '' TERM
    echo "$2" > "$ANDROID_HOME/name"
    echo "$BASHPID" > "$ANDROID_HOME/started"
    while :; do sleep 0.1; done`,
  );
  const result = run("phone");
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(root, "installed"), "utf8")).toBe(
    "system-images;android-30;google_apis;x86_64\n",
  );
  const pid = Number(readFileSync(join(root, "started"), "utf8"));
  expect(() => process.kill(pid, 0)).toThrow();
}, 60_000);

it("doesn't wait for an emulator that has stopped, or test a device it doesn't know", () => {
  gradle('<testcase name="a" />');
  stub("emulator/emulator", "echo 'Unknown AVD name'; exit 17");
  stub("scripts/dev/wait-device.sh", "exec sleep 600");
  const result = run("phone");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Unknown AVD name");
  expect(readFileSync(join(root, "gradle"), "utf8")).not.toContain("connected");
  expect(run("watch").status).toBe(64);
  expect(run("phone", "a b").status).toBe(64);
}, 60_000);
