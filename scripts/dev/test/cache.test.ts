import { execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { cacheDir, cached, fingerprint } from "../cache.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo() {
  const cwd = mkdtempSync(join(tmpdir(), "owm-cache-"));
  dirs.push(cwd);
  execFileSync("git", ["init", "-q"], { cwd });
  mkdirSync(join(cwd, "src"));
  return cwd;
}

it("keys working files by name and content across checkouts, including untracked edits", () => {
  const a = repo(),
    b = repo();
  const key = (cwd: string) => fingerprint(["src"], cwd);
  for (const cwd of [a, b]) writeFileSync(join(cwd, "src", "main.ts"), "one");
  execFileSync("git", ["add", "src"], { cwd: a });
  expect(key(a)).toBe(key(b));
  writeFileSync(join(a, "src", "main.ts"), "two");
  expect(key(a)).not.toBe(key(b));
  writeFileSync(join(b, "src", "main.ts"), "two");
  writeFileSync(join(a, "pnpm-lock.yaml"), "changed");
  expect(key(a)).not.toBe(key(b));
});

it.runIf(process.platform === "linux")(
  "shares successful output and rejects failures and changing inputs",
  () => {
    const dir = cacheDir(repo());
    const key = () => "a".repeat(64);
    const fail = () => {
      throw new Error("failed");
    };
    expect(() => cached(dir, key, fail)).toThrow("failed");
    let id = key();
    expect(() =>
      cached(
        dir,
        () => id,
        () => {
          id = "b".repeat(64);
        },
      ),
    ).toThrow("Inputs changed");
    cached(dir, key, (out) => writeFileSync(join(out, "result"), "ok"));
    expect(readFileSync(join(cached(dir, key, fail), "result"), "utf8")).toBe("ok");
  },
);

it.runIf(process.platform === "linux")("removes what nobody used for hours", () => {
  const dir = cacheDir(repo());
  const make = (name: string) =>
    cached(
      dir,
      () => name.repeat(64),
      () => {},
    );
  const usedHoursAgo = (path: string, hours: number) => {
    const then = new Date(Date.now() - hours * 3600_000);
    utimesSync(path, then, then);
  };
  const [old, recent, reused] = [make("a"), make("b"), make("c")];
  const killed = join(dir, ".building-killed");
  mkdirSync(killed);
  for (const path of [old, killed]) usedHoursAgo(path, 7);
  usedHoursAgo(recent, 3);
  usedHoursAgo(reused, 7);
  make("c"); // using it counts
  const added = make("d");
  expect(readdirSync(dir).filter((name) => name.startsWith("."))).toEqual([]);
  expect([old, recent, reused, added].map((path) => existsSync(path))).toEqual([
    false,
    true,
    true,
    true,
  ]);
});

it.runIf(process.platform === "linux")(
  "concurrent processes only build the same output once",
  async () => {
    const dir = repo();
    const program = `
    import { cached } from "${new URL("../cache.ts", import.meta.url).href}";
    import { appendFileSync } from "node:fs";
    cached(process.cwd(),()=>"1".repeat(64),()=>{
      appendFileSync("calls","built");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,250);
    });
  `;
    const start = () =>
      new Promise<void>((resolve, reject) => {
        execFile(process.execPath, ["--input-type=module", "-e", program], { cwd: dir }, (err) =>
          err ? reject(err) : resolve(),
        );
      });
    await Promise.all([start(), start()]);
    expect(readFileSync(join(dir, "calls"), "utf8")).toBe("built");
  },
);
