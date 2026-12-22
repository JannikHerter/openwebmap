import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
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

const env = () => ({ ...process.env, ANDROID_HOME: root, OWM_HEAVY_LOCKED: "1", CI: "" });

const run = (...args: string[]) =>
  spawnSync("bash", [script, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: env(),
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
  for (const installed of ["emulator", image]) {
    writeFileSync(join(root, installed, "package.xml"), "<xml/>");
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

it("waits for the download of a missing image", () => {
  gradle('<testcase name="a" />');
  rmSync(join(root, image), { recursive: true });
  // still downloading when Gradle is done
  stub(
    "cmdline-tools/latest/bin/sdkmanager",
    `until [[ -s "$ANDROID_HOME/gradle" ]]; do sleep 0.05; done
    echo "$*" > "$ANDROID_HOME/installed"`,
  );
  const result = run("phone");
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(root, "installed"), "utf8")).toBe(
    "system-images;android-30;google_apis;x86_64\n",
  );
}, 60_000);

it("downloads only what is missing, and again after a failed download", () => {
  const calls = () => readFileSync(join(root, "installed"), "utf8").trim().split("\n");
  // like the real one, it leaves the package's folder behind when the download fails
  stub(
    "cmdline-tools/latest/bin/sdkmanager",
    `echo "$*" >> "$ANDROID_HOME/installed"
    mkdir -p "$ANDROID_HOME/${image}/.installer"
    [[ -e "$ANDROID_HOME/online" ]] || exit 1
    echo x > "$ANDROID_HOME/${image}/package.xml"`,
  );
  expect(run("install", "phone").status).toBe(0);
  expect(existsSync(join(root, "installed"))).toBe(false);
  rmSync(join(root, image), { recursive: true });
  expect(run("install", "phone").status).not.toBe(0);
  writeFileSync(join(root, "online"), "");
  expect(run("install", "phone").status).toBe(0);
  expect(run("install", "phone").status).toBe(0);
  const phone = "system-images;android-30;google_apis;x86_64";
  expect(calls()).toEqual([phone, phone]);
  rmSync(join(root, "emulator/package.xml"));
  run("install", "phone");
  expect(calls()[2]).toBe("emulator");
  expect(existsSync(join(root, "gradle"))).toBe(false);
  expect(existsSync(join(root, "started"))).toBe(false);
  expect(run("install").status).toBe(64);
  expect(run("phone", "install", "x").status).toBe(64);
}, 60_000);

it("leaves no emulator behind, even one that ignores being stopped, however often it is told", async () => {
  stub(
    "emulator/emulator",
    `trap 'echo asked > "$ANDROID_HOME/asked"' TERM
    echo "$BASHPID" > "$ANDROID_HOME/started"
    while :; do sleep 0.1; done`,
  );
  // both signals come while Gradle builds: the second once the emulator has been asked to stop
  stub(
    "apps/android/gradlew",
    `until [[ -s "$ANDROID_HOME/started" ]]; do sleep 0.05; done
    kill -TERM "$PPID"
    (until [[ -s "$ANDROID_HOME/asked" ]] || ! kill -0 "$PPID"; do sleep 0.05; done; kill -TERM "$PPID") &`,
  );
  const child = spawn("bash", [script, "phone"], {
    cwd: root,
    stdio: "ignore",
    env: { ...env(), BASH_ENV: join(import.meta.dirname, "fake-clock.sh") },
  });
  const [code] = await once(child, "exit");
  expect(code).toBe(143);
  const pid = Number(readFileSync(join(root, "started"), "utf8"));
  expect(() => process.kill(pid, 0)).toThrow();
  expect(existsSync(join(root, "apps/android/app/build/emulator/avd"))).toBe(false);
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
