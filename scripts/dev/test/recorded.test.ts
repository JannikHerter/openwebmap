import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Check,
  checkEnv,
  difference,
  type Recorder,
  recorder,
  record as recordIn,
  Tree,
  verifier,
} from "../recorded.ts";

// The recorder can't run inside itself: check.ts leaves this file out of the recorded ones.
describe.runIf(process.platform === "linux" && process.arch === "x64")("recorded checks", () => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "owm-recorded-")));
  const tools = recorder(join(top, "cache")) as Recorder;
  afterAll(() => rmSync(top, { recursive: true, force: true }));

  let root = "";
  let count = 0;
  const write = (file: string, text = "", at = root) => {
    mkdirSync(dirname(join(at, file)), { recursive: true });
    writeFileSync(join(at, file), text);
  };
  /** A small repo with everything the check below looks at, two folders deep like a worktree. */
  function repo() {
    const dir = join(top, `work-${++count}`, "repo");
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: dir });
    for (const file of ["src/a.txt", "src/deep/b.txt", "src/other.txt", "elsewhere/c.txt"])
      write(file, file, dir);
    write("bin/tool", "#!/bin/sh\ncat src/deep/b.txt\n", dir);
    execFileSync("chmod", ["+x", "bin/tool"], { cwd: dir });
    symlinkSync("elsewhere", join(dir, "link"));
    return dir;
  }
  // (an agent's PATH can start with programs of its own, which read more)
  const ENV: NodeJS.ProcessEnv = { ...process.env, PATH: "/usr/bin:/bin" };
  const recordings = join(top, "recordings");
  const check = (script: string, env = ENV): Check => {
    return { name: "", cwd: ".", command: ["bash", "-c", script], env };
  };
  const record = (c: Check) => recordIn(c, recordings, root, tools, true);
  /** Why the check has to run again. Nothing: it doesn't. */
  const changed = (c = check(SCRIPT)) => difference(c, recordings, new Tree(root));

  // looks at: a file, a folder's names, a file that isn't there, a file behind a link, and one
  // that a program of its own reads
  const SCRIPT = `
    read -r a < src/a.txt; for f in src/*.txt; do :; done; [ ! -e src/config ] || exit 1
    [ ! -e ../above.json ] || exit 1; [ ! -e /root/x ]
    cat link/c.txt >/dev/null; bin/tool >/dev/null; t=$(mktemp); echo x > "$t"; cat "$t"; rm "$t"`;

  beforeEach(async () => {
    expect(tools, "needs a C compiler").toBeDefined();
    rmSync(recordings, { recursive: true, force: true });
    mkdirSync(recordings);
    root = repo();
    execFileSync("sleep", ["0.02"]); // the files are older than the run
    expect(changed()).toBeDefined();
    expect(await record(check(SCRIPT))).toBeUndefined();
    expect(changed()).toBeUndefined();
  });

  it.each<[string, () => void]>([
    ["a file it read", () => write("src/a.txt", "changed")],
    ["a file a child read", () => write("src/deep/b.txt", "changed")],
    ["a file behind a link", () => write("elsewhere/c.txt", "changed")],
    ["a program", () => write("bin/tool", "#!/bin/sh\nexit 1\n")],
    ["a right", () => execFileSync("chmod", ["-x", join(root, "bin/tool")])],
    ["a file that is gone", () => rmSync(join(root, "src/a.txt"))],
    ["a new file in a folder it listed", () => write("src/new.txt")],
    [
      "a renamed file there",
      () => renameSync(join(root, "src/other.txt"), join(root, "src/o.txt")),
    ],
    ["a file it looked for", () => write("src/config")],
    ["a file it looked for above the repo", () => write("../above.json")],
    [
      "a file that became a folder",
      () => {
        rmSync(join(root, "src/a.txt"));
        write("src/a.txt/x");
      },
    ],
    [
      "where a link leads, to the same text",
      () => {
        write("copy/c.txt", "elsewhere/c.txt");
        rmSync(join(root, "link"));
        symlinkSync("copy", join(root, "link"));
      },
    ],
  ])("runs again after a change of %s", (_, change) => {
    change();
    expect(changed()).toBeDefined();
  });

  it("stays valid after changes it can't see, and in another checkout", () => {
    write("src/other.txt", "only its name was listed");
    write("src/deep/new.txt");
    write("elsewhere/d.txt");
    write("infra/compose.yml");
    write("src/dist/bundle.js"); // ignored outputs
    write("src/.gradle/x.lock");
    const now = new Date();
    utimesSync(join(root, "src/a.txt"), now, now);
    expect(changed()).toBeUndefined();
    root = repo();
    expect(changed()).toBeUndefined();
    write("src/a.txt", "changed");
    expect(changed()).toBeDefined();
  });

  it("stays valid in a worktree with the same packages, installed at another time", async () => {
    const install = (time: string, folder = ".pnpm") =>
      write(
        "node_modules/.modules.yaml",
        JSON.stringify({ layoutVersion: 5, prunedAt: time, virtualStoreDir: folder }, null, 2),
      );
    const again = () => changed(check("cat node_modules/.modules.yaml"));
    install("Tue, 22 Dec 2026 19:39:37 GMT");
    execFileSync("sleep", ["0.02"]);
    expect(await record(check("cat node_modules/.modules.yaml"))).toBeUndefined();
    root = repo();
    install("Wed, 23 Dec 2026 01:05:39 GMT");
    expect(again()).toBeUndefined();
    install("Wed, 23 Dec 2026 01:05:39 GMT", "../store");
    expect(again()).toBeDefined();
  });

  describe("with a package that all worktrees share", () => {
    const FILE = "node_modules/lib/index.js";
    const longAgo = new Date("2026-01-01");
    /** Puts a file into pnpm's store, under its content's name, and returns its path there. */
    const stored = (text: string, program = false) => {
      const name = createHash("sha512").update(text).digest("hex");
      const path = join(top, "store/files", name.slice(0, 2), name.slice(2));
      const file = program ? `${path}-exec` : path;
      mkdirSync(dirname(file), { recursive: true });
      rmSync(file, { force: true }); // the last test may have changed it
      writeFileSync(file, text, { mode: program ? 0o755 : 0o644 });
      utimesSync(file, longAgo, longAgo);
      return file;
    };
    const paths = {
      FILE: "",
      OTHER: "",
      INSTALLED: join(top, "installed"),
      ADDED: join(top, "added"),
    };
    beforeEach(() => {
      write("node_modules/.modules.yaml", JSON.stringify({ storeDir: join(top, "store") }));
      write("node_modules/lib/package.json");
      write("node_modules/program/package.json");
      paths.FILE = join(root, FILE);
      paths.OTHER = stored("module two");
      for (const path of [paths.INSTALLED, paths.ADDED]) rmSync(path, { force: true });
      linkSync(stored("module one"), paths.FILE);
      linkSync(paths.FILE, paths.INSTALLED);
      execFileSync("sleep", ["0.02"]);
    });
    /** Records a check that reads the package's file, and lets another program do `meanwhile`. */
    const during = async (meanwhile: string, file = FILE) => {
      const [read, done] = [join(root, "../read"), join(root, "../done")];
      execFileSync("mkfifo", [read, done]);
      const script = `read -r _ < ${read}; ${meanwhile}; echo > ${done}`;
      const other = spawn("bash", ["-ec", script], { env: { ...ENV, ...paths } });
      // ("<>" writes, too: the pipes count as the check's own temporary files)
      const recorded = record(check(`cat ${file}; echo > ${read}; read -r _ <> ${done}`));
      expect((await once(other, "close"))[0]).toBe(0);
      return recorded;
    };
    const TOUCH = 'touch -d 2026-01-01 "$FILE"';

    it.each([
      ["another worktree is installed", 'ln "$FILE" "$ADDED"'],
      ["another worktree is deleted", 'rm "$INSTALLED"'],
    ])("keeps the recording when %s", async (_, meanwhile) => {
      expect(await during(meanwhile)).toBeUndefined();
    });

    it("keeps the recording of a program, too", async () => {
      const file = "node_modules/program/run";
      linkSync(stored("#!/bin/sh", true), join(root, file));
      execFileSync("sleep", ["0.02"]);
      expect(await during(`ln ${join(root, file)} "$ADDED"`, file)).toBeUndefined();
    });

    it.each([
      ["changed", 'echo changed > "$FILE"'],
      ["changed, with its old time", `echo changed > "$FILE"; ${TOUCH}`],
      ["changed to the same length, with its old time", `printf 'module 1ne' > "$FILE"; ${TOUCH}`],
      ["replaced by another of the store", 'ln -f "$OTHER" "$FILE"'],
      ["replaced in one step", 'ln "$OTHER" "$FILE.new"; mv "$FILE.new" "$FILE"'],
      ["made a program", 'chmod +x "$FILE"'],
    ])("keeps no recording when the file is %s", async (_, meanwhile) => {
      expect(await during(meanwhile)).toMatch(/node_modules\/lib.* changed meanwhile$/);
    });

    it("notices a file replaced after it looked at the folder", () => {
      const tree = new Tree(root, Date.now());
      tree.state("node_modules/lib", false);
      execFileSync("sleep", ["0.02"]);
      execFileSync("ln", ["-f", paths.OTHER, paths.FILE]);
      tree.state(FILE, false);
      expect(tree.changed).toBeUndefined();
      tree.lookAgain();
      expect(tree.changed).toBe(join(root, "node_modules/lib"));
    });

    it("notices a file replaced in a folder where the check writes itself", () => {
      const tree = new Tree(root, Date.now(), new Set([join(root, "node_modules/lib")]));
      execFileSync("sleep", ["0.02"]);
      execFileSync("ln", ["-f", paths.OTHER, paths.FILE]);
      tree.state(FILE, false);
      expect(tree.changed).toBe(paths.FILE);
    });
  });

  it("stays the parent of processes whose own has ended, to be allowed to look at them", async () => {
    const [go, back, out] = ["go-on", "back", "parent"].map((name) => join(top, name)) as [
      string,
      string,
      string,
    ];
    execFileSync("mkfifo", [go, back]);
    // the inner one goes on only once the one that started it has ended
    const orphan = `read -r _ < ${go}; cat src/deep/b.txt
      while read -r key value; do [ "$key" != PPid: ] || parent=$value; done < /proc/self/status
      read -r name < /proc/$parent/comm; echo "$name" > ${back}`;
    const script = `sh -c 'bash -c "$1" & ' sh "$OWM_ORPHAN"; echo > ${go}; cat ${back} > ${out}`;
    const env = { ...ENV, OWM_ORPHAN: orphan };
    expect(await record(check(script, env))).toBeUndefined();
    expect(readFileSync(out, "utf8")).toBe("record-reads\n");
    write("src/deep/b.txt", "changed");
    expect(changed(check(script, env))).toBeDefined();
  });

  it("ignores an Android build, but not another folder of that name", async () => {
    write("apps/android/app/x.kt");
    const walk = check("find apps src");
    execFileSync("sleep", ["0.02"]);
    expect(await record(walk)).toBeUndefined();
    write("apps/android/app/build/reports/x.html");
    expect(changed(walk)).toBeUndefined();
    // the other way round: recorded with a build, used without one
    rmSync(recordings, { recursive: true });
    mkdirSync(recordings);
    execFileSync("sleep", ["0.02"]);
    expect(await record(walk)).toBeUndefined();
    rmSync(join(root, "apps/android/app/build"), { recursive: true });
    expect(changed(walk)).toBeUndefined();
    write("src/build/new.test.ts");
    expect(changed(walk)).toBeDefined();
  });

  it("trusts a file beside the repo only for repos in the same folder", async () => {
    write("../beside.txt", "beside");
    execFileSync("sleep", ["0.02"]);
    expect(await record(check("cat ../beside.txt"))).toBeUndefined();
    const again = () => changed(check("cat ../beside.txt"));
    const first = root;
    root = join(root, "../neighbour");
    cpSync(first, root, { recursive: true });
    expect(again()).toBeUndefined();
    root = repo();
    write("../beside.txt", "another");
    expect(again()).toBeDefined();
  });

  it("counts the settings it could see, hides the others, and compares the programs", () => {
    expect(changed(check(SCRIPT, { ...ENV, CLAUDE_SESSION: "1" }))).toBeUndefined();
    expect(checkEnv({ ...ENV, CLAUDE_SESSION: "1" }).pass.CLAUDE_SESSION).toBeUndefined();
    expect(changed(check(SCRIPT, { ...ENV, OWM_X: "1" }))).toBeDefined();
    expect(changed(check(SCRIPT, { ...ENV, TZ: "Asia/Tokyo" }))).toBeDefined();
    write("empty/readme");
    expect(changed(check(SCRIPT, { ...ENV, PATH: `${root}/empty:${ENV.PATH}` }))).toBeUndefined();
    write("tools/cat", "#!/bin/sh\n");
    execFileSync("chmod", ["+x", "tools/cat"], { cwd: root });
    expect(changed(check(SCRIPT, { ...ENV, PATH: `${root}/tools:${ENV.PATH}` }))).toBeDefined();
  });

  it("keeps no recording of a failure, or when a file changes during the run", async () => {
    await expect(record(check("cat src/a.txt; exit 3"))).rejects.toThrow("failed (3)");
    expect(changed(check("cat src/a.txt; exit 3"))).toBeDefined();
    for (const change of [
      "echo more >> src/a.txt",
      "touch src/deep/x; ls src/deep; rm src/deep/x",
      "echo more >> src/a.txt; cat .git/HEAD", // (which can't be recorded either)
      "cp src/a.txt src/t; mv src/t src/a.txt",
    ]) {
      const script = `cat src/a.txt; ${change}`;
      expect(await record(check(script))).toMatch(/changed meanwhile$/);
      expect(changed(check(script))).toBeDefined();
    }
  });

  it("says why a run can't be recorded", async () => {
    expect(await record(check("cat .git/HEAD"))).toBe("it reads .git/HEAD");
    expect(await record(check(`ls ${tmpdir()} >/dev/null`))).toMatch(/^it lists/);
    expect(await record(check("cat /proc/self/cwd/src/a.txt"))).toMatch(/^it reads \/proc/);
    const namespaces = check("unshare -rm true || true");
    expect(await record(namespaces)).toMatch(/^system call/);
  });

  it("counts what it reads through a link of its own", async () => {
    const through = (target: string, file: string) =>
      check(`t=$(mktemp -d); ln -s "$PWD/${target}" $t/x; cat $t/${file}; rm -r $t`);
    expect(await record(through("src/a.txt", "x"))).toBeUndefined();
    expect(changed(through("src/a.txt", "x"))).toBeUndefined();
    write("src/a.txt", "changed");
    expect(changed(through("src/a.txt", "x"))).toBeDefined();
    expect(await record(through("src", "x/a.txt"))).toBe(`it makes a link to ${root}/src`);
  });

  it("keeps no pass if a file changes that the lists don't have", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const run = (script: string) =>
      verifier(root, join(top, "cache"))("group", [{ ...check(script), name: "one" }], () => "");
    const script = `cat src/a.txt; [ -e ${top}/ran ] || echo no > src/a.txt; echo >> ${top}/ran`;
    const runs = () => readFileSync(join(top, "ran"), "utf8").length;
    await run(script);
    await run(script);
    expect(runs()).toBe(2);
    await run(script);
    expect(runs()).toBe(2);
    vi.restoreAllMocks();
  });

  it("shares a run with a process that asks at the same time, and runs others meanwhile", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const file = (name: string) => join(top, name);
    execFileSync("mkfifo", [file("go")]);
    const verify = () => {
      const run = verifier(root, join(top, "cache"));
      return (name: string, script: string) =>
        run(name, [{ ...check(script), name, recorded: false }], () => "");
    };
    const [one, two] = [verify(), verify()];
    // The first run ends only once the second process has run its other check. (If this hangs,
    // the wait for a lock blocks the whole process.)
    const shared = `echo >> ${file("shared")}; read -r _ < ${file("go")}`;
    await Promise.all([
      one("shared", shared),
      two("shared", shared),
      two("other", `echo > ${file("go")}`),
    ]);
    expect(readFileSync(file("shared"), "utf8")).toBe("\n");
    vi.restoreAllMocks();
  });

  it("knows its own servers from others", async () => {
    const talk = (to: string, before = "") =>
      check(
        `exec ${process.execPath} -e '
        const net = require("node:net");
        const server = net.createServer((s) => s.end()).listen(${before || "0, '127.0.0.1'"}, () => {
          const to = ${to};
          net.connect(to).on("error", () => {}).on("close", () => server.close()).resume();
        });'`.replaceAll("'127.0.0.1'", '"127.0.0.1"'),
      );
    expect(await record(talk("server.address()"))).toBeUndefined();
    const file = JSON.stringify(join(top, "own.sock"));
    expect(await record(talk(`{ path: ${file} }`, file))).toBeUndefined();
    const others = createServer((s) => s.end()).listen(0, "127.0.0.1");
    await once(others, "listening");
    const { port } = others.address() as AddressInfo;
    expect(await record(talk(`{ port: ${port}, host: "127.0.0.1" }`))).toBe(
      `it talks to another program (127.0.0.1:${port})`,
    );
    others.close();
  });

  it("forgets a pass after a week: a test can break with the date", () => {
    vi.setSystemTime(Date.now() + 6 * 86400_000);
    expect(changed()).toBeUndefined();
    vi.setSystemTime(Date.now() + 2 * 86400_000);
    expect(changed()).toBeDefined();
    vi.useRealTimers();
  });

  it("sees programs that the library isn't loaded into", async () => {
    const script = "env -i cat src/deep/b.txt; cd src; cat ./deep/../a.txt";
    expect(await record(check(script))).toBeUndefined();
    expect(changed(check(script))).toBeUndefined();
    write("src/deep/b.txt", "changed");
    expect(changed(check(script))).toBeDefined();
  });

  it("sees a script's interpreter, which the kernel opens", async () => {
    const interpreter = join(root, "bin/interpreter");
    execFileSync("cp", ["/bin/cat", interpreter]);
    write("bin/script", `#! ${interpreter} -\n`);
    execFileSync("chmod", ["+x", join(root, "bin/script")]);
    execFileSync("sleep", ["0.02"]);
    expect(await record(check("bin/script"))).toBeUndefined();
    expect(changed(check("bin/script"))).toBeUndefined();
    execFileSync("cp", ["/bin/head", interpreter]);
    expect(changed(check("bin/script"))).toBeDefined();
  });

  it("keeps at most 30 recordings, and nothing of killed runs", async () => {
    mkdirSync(join(recordings, ".recording-old/x"), { recursive: true });
    utimesSync(join(recordings, ".recording-old"), 1, 1);
    for (let i = 0; i < 40; i++)
      writeFileSync(join(top, "recordings", `${String(i).padStart(27, "x")}.reads.gz`), "");
    write("src/a.txt", "changed");
    execFileSync("sleep", ["0.02"]);
    expect(await record(check(SCRIPT))).toBeUndefined();
    expect(changed()).toBeUndefined();
    expect(readdirSync(recordings)).toHaveLength(30);
  });
});
