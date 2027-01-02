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
import { expect, it } from "vitest";

it("only starts on a free emulator serial and releases its own emulator after test failure", () => {
  const root = mkdtempSync(join(tmpdir(), "owm-light-"));
  try {
    const script = "apps/android/scripts/light-avd.sh";
    for (const dir of ["apps/android/scripts", "scripts/dev", "emulator", "OWM_Light_API_30.avd"]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    copyFileSync(
      new URL("../../../apps/android/scripts/light-avd.sh", import.meta.url),
      join(root, script),
    );
    writeFileSync(join(root, "OWM_Light_API_30.avd/config.ini"), "existing");
    const stub = (name: string, body: string) =>
      writeFileSync(join(root, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    stub(
      "adb",
      `case "$*" in
      devices) echo 'emulator-5554 device';;
      '-s emulator-5556 emu avd name') echo OWM_Light_API_30;;
      *) exit 1;;
    esac`,
    );
    stub(
      "emulator/emulator",
      `trap 'echo stopped > "$ANDROID_HOME/stopped"; exit' TERM
    echo "$*" > "$ANDROID_HOME/started"
    while :; do sleep 0.1; done`,
    );
    stub(
      "scripts/dev/wait-device.sh",
      `[[ $1 == emulator-5556 ]] || exit 1
    for i in {1..100}; do if [[ -s "$ANDROID_HOME/started" ]]; then exit 0; fi; sleep 0.05; done
    exit 1`,
    );
    stub("apps/android/scripts/connected-test.sh", '[[ $* == "emulator-5556 live" ]] && exit 42');
    const run = (serial: string) =>
      spawnSync("bash", [script, serial, "live"], {
        cwd: root,
        timeout: 15000,
        env: {
          ...process.env,
          PATH: `${root}:${process.env.PATH}`,
          ANDROID_HOME: root,
          ANDROID_AVD_HOME: root,
          OWM_HEAVY_LOCKED: "1",
        },
      }).status;
    expect(run("physical")).toBe(64);
    expect(run("emulator-5554")).toBe(1);
    expect(existsSync(join(root, "started"))).toBe(false);
    expect(run("emulator-5556")).toBe(42);
    expect(readFileSync(join(root, "started"), "utf8")).toContain(
      "-port 5556 -no-window -gpu host -feature VulkanAllocateHostMemory",
    );
    expect(existsSync(join(root, "stopped"))).toBe(true);
    stub("emulator/emulator", "exit 17");
    stub("scripts/dev/wait-device.sh", "exec sleep 60");
    expect(run("emulator-5556")).toBe(17);
    expect(readFileSync(join(root, "OWM_Light_API_30.avd/config.ini"), "utf8")).toBe("existing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
