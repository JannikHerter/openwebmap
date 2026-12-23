/**
 * Reuses a passed check as long as nothing it looked at has changed. Nobody keeps a list of
 * inputs: lib/record-reads.c notes every path a run asks the kernel for, whether it was there or
 * not, and this file keeps what was found under each (docs/development.md#shared-machine).
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, normalize, relative } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("base64url").slice(0, 27);

const SOURCE = join(import.meta.dirname, "lib/record-reads.c");
/** Recordings of another version of this file or of the recorder mean something else. */
const VERSION = hash(readFileSync(import.meta.filename, "utf8") + readFileSync(SOURCE, "utf8"));

/** Recordings kept per check: worktrees differ, and each is one file of at most 0.3 MB. */
const KEEP = 30;
const KEEP_MS = 7 * 86400_000;

/**
 * What git ignores: a folder with one of these counts as the same, or a worktree with an Android
 * build couldn't use another's passes. (A file that a check really reads still counts.)
 */
const OUTPUT =
  /^(dist|coverage|test-results|(playwright|blob)-report|all-blob-reports|\.bench|\.gradle|\.kotlin|\.idea|local\.properties|build-shield-tiles\.bundle\.mjs|\.DS_Store|__pycache__|\.vite-temp|\.vitest-cache|.*\.tsbuildinfo)$/;
/** Elsewhere a folder "build" could be source. (Paths are relative to the repo.) */
const ANDROID_BUILD = /^apps\/android\/(.+\/)?build$/;
const isOutput = (path: string) => OUTPUT.test(basename(path)) || ANDROID_BUILD.test(path);
/**
 * What the checks themselves write: Vite's compiled config, how long Vitest's files took (it
 * starts with the slow ones), and what TypeScript and Python know of files they look at again.
 */
const OWN_FOLDERS = ["node_modules/.vite-temp", "node_modules/.vite/vitest"];
const OWN_OUTPUT =
  /(^|\/)(node_modules\/\.vite(-temp|\/vitest)(\/|$)|__pycache__(\/|$)|[^/]+\.tsbuildinfo$)/;

/** Vite reads where pnpm keeps the packages. The time of the install differs per worktree. */
const INSTALLED = /\/node_modules\/\.modules\.yaml$/;
const INSTALL_TIME = /^ *"prunedAt": "[^"]*",?$/m;

/** The state of the machine, not of files. */
const MACHINE = /^\/(proc|sys|dev)(\/|$)/;
/** This machine, as the address in front of a port. */
const LOOPBACK = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)(?=:\d+$)/;
/** Asked by the C library for user and host names; Fedora's crash reports. */
const SYSTEM_SOCKET = /^(\/var)?\/run\/(nscd|systemd|dbus|abrt)\/|^\/var\/lib\/sss\//;

/** Settings a check may depend on: passed on, and part of the recording. */
const ENV =
  /^(OWM_.*|VITE_.*|VITEST.*|NODE_.*|LC_.*|LD_.*|XDG_(CACHE|CONFIG|DATA|STATE)_HOME|LANG|LANGUAGE|TZ|HOME|USER|LOGNAME|SHELL|JAVA_HOME|ANDROID_HOME|DEBUG|FORCE_COLOR|NO_COLOR|.*_proxy|.*_PROXY)$/;
/** Passed on only: the programs found on PATH are compared instead, temporary files don't last. */
const ENV_LOOSE = /^(PATH|TERM|TMPDIR)$/;

/** The check sees no other variable, so it can't depend on one (a session's id, a token …). */
export function checkEnv(env: NodeJS.ProcessEnv = process.env): {
  pass: NodeJS.ProcessEnv;
  key: string;
} {
  const all = Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    pass: {
      ...Object.fromEntries(all.filter(([k]) => ENV.test(k) || ENV_LOOSE.test(k))),
      // Without it, bash can think it was started over the network and reads ~/.bashrc.
      SHLVL: "2",
    },
    key: hash(JSON.stringify(all.filter(([k]) => ENV.test(k)))),
  };
}

const inside = (path: string, dir: string) =>
  path === dir || path.startsWith(dir === "/" ? "/" : `${dir}/`);

/** `links`: the texts of the links on the way. */
type Found = { real: string; stat?: Stats; links?: string };

/**
 * What is on the disk now, each path looked up once. With `since`, `changed` names the first
 * path that was changed after that moment (ctime: no program can set it back). For files that
 * pnpm installed see `onlyLinked`.
 */
export class Tree {
  changed: string | undefined;
  private found = new Map<string, Found>();
  private contents = new Map<string, string>();
  readonly root: string;
  readonly since: number;
  /** Folders of the repo that the check itself wrote a cache file into. */
  private written: Set<string>;
  /** Where pnpm keeps the packages. */
  private store: string | undefined;
  /** The files `onlyLinked` let pass, with their ctime. */
  private linked = new Map<string, number>();

  constructor(root: string, since = Number.POSITIVE_INFINITY, written = new Set<string>()) {
    this.root = root;
    this.since = since;
    this.written = written;
  }

  private note(path: string, stat: Stats) {
    if (stat.ctimeMs < this.since || this.onlyLinked(path, stat)) return;
    // Outside the repo, others work in the same folders (the home folder, /tmp).
    if (stat.isDirectory() && (!inside(path, this.root) || this.written.has(path))) return;
    this.changed ??= path;
  }

  /**
   * All worktrees share the files pnpm installs (hard links to its store), so installing or
   * deleting another worktree changes their ctime. The store names a file after its content: if
   * that still fits, it is the file that was installed. (Not noticed: a file changed in place and
   * back again during the run, with its old time or only its rights.)
   */
  private onlyLinked(path: string, stat: Stats): boolean {
    if (!stat.isFile() || stat.nlink < 2 || stat.mtimeMs >= this.since) return false;
    const folder = dirname(path);
    // Another file in its place shows in the folder's ctime, where that counts.
    if (!inside(path, join(this.root, "node_modules")) || this.written.has(folder)) return false;
    if (this.linked.get(path) === stat.ctimeMs) return true;
    try {
      this.store ??= String(
        JSON.parse(readFileSync(join(this.root, "node_modules/.modules.yaml"), "utf8")).storeDir,
      );
      const name = createHash("sha512").update(readFileSync(path)).digest("hex");
      const program = stat.mode & 0o111 ? "-exec" : "";
      const stored = lstatSync(
        join(this.store, "files", name.slice(0, 2), name.slice(2) + program),
      );
      if (stored.ino !== stat.ino || stored.dev !== stat.dev) return false;
    } catch {
      return false; // not from the store, or not in the way this knows
    }
    this.linked.set(path, stat.ctimeMs);
    return true;
  }

  /**
   * Call it at the end: looks again at the folders of the files that `onlyLinked` let pass, which
   * it may have looked at before one of them was replaced.
   */
  lookAgain() {
    const folders = new Set<string>();
    for (const path of this.linked.keys())
      for (let dir = dirname(path); dir !== this.root && !folders.has(dir); dir = dirname(dir))
        folders.add(dir);
    for (const dir of folders) {
      const stat = lstatSync(dir, { throwIfNoEntry: false });
      if (stat) this.note(dir, stat);
      else this.changed ??= dir;
    }
  }

  /** Follows the links as the kernel does. No `stat`: nothing there. */
  find(path: string): Found {
    const known = this.found.get(path);
    if (known) return known;
    const found = this.look(path);
    this.found.set(path, found);
    return found;
  }

  private look(path: string): Found {
    if (path === "" || path === "/") return { real: "/", stat: statSync("/") };
    const cut = path.lastIndexOf("/");
    const parent = this.find(path.slice(0, cut));
    if (!parent.stat?.isDirectory()) return { ...parent, stat: undefined };
    const name = path.slice(cut + 1);
    if (name === "" || name === ".") return parent;
    const via = (found: Found, links = parent.links) =>
      links ? { ...found, links: `${links} ${found.links ?? ""}` } : found;
    if (name === "..") return via(this.find(dirname(parent.real)));
    const full = parent.real === "/" ? `/${name}` : `${parent.real}/${name}`;
    if (full !== path) return via(this.find(full));
    let stat: Stats | undefined;
    try {
      stat = lstatSync(full, { throwIfNoEntry: false });
    } catch {} // no right to look: the check has none either
    if (!stat) return { real: full };
    this.note(full, stat);
    if (!stat.isSymbolicLink()) return { real: full, stat };
    const target = readlinkSync(full);
    // (for a circle of links)
    this.found.set(path, { real: full, links: target });
    return via(this.find(target.startsWith("/") ? target : `${parent.real}/${target}`), target);
  }

  private content({ real, stat }: Found): string {
    const known = this.contents.get(real);
    if (known) return known;
    let content: string;
    // programs and libraries of the system
    if (stat && stat.size > 1e6 && !inside(real, this.root))
      content = `${stat.size}-${stat.mtimeMs}-${stat.ino}`;
    else
      try {
        const data = readFileSync(real);
        content = hash(INSTALLED.test(real) ? data.toString().replace(INSTALL_TIME, "") : data);
        if (this.since < Number.POSITIVE_INFINITY) this.note(real, lstatSync(real));
      } catch (err) {
        content = String((err as NodeJS.ErrnoException).code);
      }
    this.contents.set(real, content);
    return content;
  }

  private listing({ real }: Found): string {
    const known = this.contents.get(real);
    if (known) return known;
    let names: string;
    try {
      names = readdirSync(real, { withFileTypes: true })
        .filter((e) => !isOutput(relative(this.root, join(real, e.name))))
        .map((e) => `${e.name}\0${e.isDirectory() ? "d" : e.isSymbolicLink() ? "l" : "f"}`)
        .sort()
        .join("\0");
    } catch (err) {
      names = String((err as NodeJS.ErrnoException).code);
    }
    const content = hash(names);
    this.contents.set(real, content);
    return content;
  }

  /** The state of a program or file, without its name. */
  identity(found: Found, listed = false): string {
    const { stat } = found;
    if (!stat) return "-";
    if (stat.isDirectory()) return listed ? `D${this.listing(found)}` : "d";
    if (!stat.isFile()) return "s";
    return `${stat.mode & 0o111 ? "x" : "f"}${this.content(found)}`;
  }

  /** `path`: relative to the repo, or absolute. `listed`: a folder's names were read too. */
  state(path: string, listed: boolean): string {
    // A folder in the main checkout, a file with the worktree's own name in the others.
    if (path === ".git") return this.find(`${this.root}/.git`).stat ? "g" : "-";
    const full = path.startsWith("/") ? path : path === "." ? this.root : `${this.root}/${path}`;
    const found = this.find(full);
    const state = this.identity(found, listed);
    return found.links ? `${state} ${found.links.replaceAll(`${this.root}/`, "")}` : state;
  }

  /** Whether a folder above the repo has `name` (node_modules, package.json, tsconfig.json …). */
  above(name: string): boolean {
    for (let dir = this.root; dir !== "/"; ) {
      dir = dirname(dir);
      if (this.find(join(dir, name)).stat) return true;
    }
    return false;
  }

  /** The program a name means. */
  which(name: string, path: string | undefined): string | undefined {
    for (const dir of (path ?? "").split(delimiter)) {
      if (!dir.startsWith("/")) continue;
      const found = this.find(join(dir, name));
      if (!found.stat?.isFile()) continue;
      try {
        accessSync(found.real, constants.X_OK);
      } catch {
        continue;
      }
      return join(dir, name);
    }
  }

  tool(name: string, path: string | undefined): string {
    const program = this.which(name, path);
    return program ? this.identity(this.find(program)) : "-";
  }
}

/** How the reasons end that say nothing about the check, only about this run. */
const MEANWHILE = "meanwhile";

/** A line per thing the check looked at: its state, a tab, its name. */
type Lines = string[];

/**
 * Turns the recorder's list into the recording: what is there now under every path. Returns a
 * reason instead when the list can't be trusted, or something changed since the start.
 */
export function describe(
  records: string[],
  tree: Tree,
  path: string | undefined,
  tmp = [tmpdir(), "/tmp", "/var/tmp"],
  home = homedir(),
): Lines | string {
  if (records.at(-2) !== "." || records.at(-1) !== "") return "the recorder was stopped";
  const { root } = tree;
  const tmps = new Set(tmp.flatMap((dir) => [dir, tree.find(dir).real]));
  const tools = new Set<string>();
  const bins = new Set((path ?? "").split(delimiter));
  const seen = new Map<string, boolean>();
  const made = new Set<string>();
  const targets = new Set<string>();
  // its own servers: a port, or a socket's path
  const own = new Set(
    records.filter((r) => r[0] === "l").map((r) => r.slice(1).replace(/^[\d.a-f:]+:(?=\d+$)/, ":")),
  );
  // The first thing that can't be recorded. (What changed meanwhile counts more: look on.)
  let problem: string | undefined;
  const cannot = (reason: string) => {
    problem ??= reason;
  };
  for (const record of records.slice(0, -2)) {
    const kind = record[0];
    const name = record.slice(1);
    if (kind === "!") {
      cannot(name);
      continue;
    }
    if (name.includes("\n")) {
      cannot("it reads a file with a line break in its name");
      continue;
    }
    if (kind === "l") continue;
    if (kind === "c") {
      // port 0: the C library looks which address it would come from
      const nobody = name.endsWith(":0") || SYSTEM_SOCKET.test(name);
      if (!nobody && !own.has(name.replace(LOOPBACK, "")))
        cannot(`it talks to another program (${name})`);
      continue;
    }
    if (kind === "s") {
      targets.add(normalize(name));
      continue;
    }
    // "a//b", "a/./b", "a/" (not "..": that depends on links)
    const clean = name.replace(/\/(\.?\/)+/g, "/").replace(/(.)\/\.?$/, "$1");
    if (kind === "w") made.add(clean);
    seen.set(clean, seen.get(clean) || kind !== "r");
  }
  const temporary = (file: string) => {
    try {
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat && stat.ctimeMs < tree.since) return false; // from before
    } catch {} // no right to look, or a circle of links
    for (const dir of tmps) {
      if (!inside(file, dir)) continue;
      for (let at = file; at !== dir; at = dirname(at)) if (made.has(at)) return true;
    }
    return false;
  };
  // What it reads through a link of its own, gone by now, has another name in the list.
  for (const target of targets) {
    if (MACHINE.test(target) || temporary(target)) continue;
    if (tree.find(target).stat?.isDirectory()) cannot(`it makes a link to ${target}`);
    if (!seen.has(target)) seen.set(target, false);
  }

  const lines: Lines = [];
  const above = new Set<string>();
  let beside = false;
  for (const [file, listed] of seen) {
    if (/^\/proc\/.+\/(cwd|root)\//.test(file)) cannot(`it reads ${file}`);
    if (MACHINE.test(file)) continue;
    if (bins.has(dirname(file))) {
      const name = basename(file);
      tools.add(name);
      // (not only the first of that name on PATH, if it was looked at)
      if (!inside(file, root) && (!tree.find(file).stat || tree.which(name, path) === file))
        continue;
    }
    if (inside(file, root)) {
      const inRepo = file.slice(root.length + 1) || ".";
      if (inRepo.startsWith(".git/") || (inRepo === ".git" && listed)) {
        cannot(`it reads ${inRepo}`);
        continue;
      }
      if (OWN_OUTPUT.test(inRepo)) continue;
      const state = tree.state(inRepo, listed);
      // The search for test files walks through them where there are any.
      const folders = inRepo.split("/").map((_, i, all) => all.slice(0, i + 1).join("/"));
      if (/^d/i.test(state) && folders.some(isOutput)) continue;
      lines.push(`${state}\t${inRepo}`);
      continue;
    }
    if (tmps.has(file)) {
      if (listed && !made.has(file)) cannot(`it lists ${file}`);
      continue;
    }
    if (temporary(file)) continue;
    if (inside(root, file)) {
      if (listed) cannot(`it lists ${file}`);
      continue; // a folder the repo is in
    }
    if (!tree.find(file).stat) {
      let missing = file;
      while (!tree.find(dirname(missing)).stat) missing = dirname(missing);
      // looked for in every folder above the repo, which other worktrees have others of
      if (inside(root, dirname(missing)) && !tree.above(basename(missing))) {
        above.add(basename(missing));
        // (~/.npmrc, also for a worktree elsewhere)
        if (dirname(missing) !== home) continue;
      }
    }
    let shared = root;
    while (!inside(file, shared)) shared = dirname(shared);
    beside ||= !inside(home, shared);
    lines.push(`${tree.state(file, listed)}\t${file}`);
  }
  // "../file" is another file for a worktree in another folder. (Home is the same for all.)
  if (beside) lines.push(`in\t${dirname(root)}`);
  for (const name of above) lines.push(`above\t${name}`);
  for (const name of tools) lines.push(`tool ${tree.tool(name, path)}\t${name}`);
  tree.lookAgain();
  if (tree.changed) return `${tree.changed} changed ${MEANWHILE}`;
  if (problem) return problem;
  // What changes most first: a recording that doesn't fit is put aside after a few files.
  const rank = (line: string) => {
    const file = line.slice(line.indexOf("\t") + 1);
    return file.startsWith("/") ? 2 : file.includes("node_modules") ? 1 : 0;
  };
  return lines
    .map((line) => [rank(line), line] as const)
    .sort(([a, x], [b, y]) => a - b || (x < y ? -1 : 1))
    .map(([, line]) => line);
}

/** The first thing that isn't as recorded, or nothing. */
function firstChange(lines: string, tree: Tree, path: string | undefined): string | undefined {
  for (let at = 0; at < lines.length; ) {
    let end = lines.indexOf("\n", at);
    if (end < 0) end = lines.length;
    const tab = lines.indexOf("\t", at);
    const state = lines.slice(at, tab);
    const name = lines.slice(tab + 1, end);
    at = end + 1;
    const same =
      state === "above"
        ? !tree.above(name)
        : state === "in"
          ? dirname(tree.root) === name
          : state.startsWith("tool ")
            ? tree.tool(name, path) === state.slice(5)
            : tree.state(name, state[0] === "D") === state;
    if (!same) return name;
  }
}

export type Recorder = { program: string; library: string };

/**
 * Builds the recorder once per version. Nothing without a C compiler or the kernel's help, or
 * when it misses the one file of a trial run.
 */
export function recorder(cache: string): Recorder | undefined {
  const dir = join(cache, `record-reads-${hash(readFileSync(SOURCE))}`);
  const at = (folder: string) => ({
    program: join(folder, "record-reads"),
    // LD_PRELOAD can't name a path with these: every call is then stopped, slower
    library: /[\s:]/.test(folder) ? "" : join(folder, "library.so"),
  });
  if (existsSync(dir)) return at(dir);
  mkdirSync(cache, { recursive: true });
  const tmp = mkdtempSync(join(cache, ".building-"));
  try {
    const { program, library } = at(tmp);
    const cc = (...args: string[]) => spawnSync("cc", ["-O2", ...args, SOURCE]).status === 0;
    if (!cc("-o", program) || !cc("-DLIBRARY", "-shared", "-fPIC", "-o", join(tmp, "library.so")))
      return undefined;
    for (const lib of [library, ""]) {
      const out = join(tmp, "out");
      if (spawnSync(program, [out, lib, "cat", SOURCE]).status !== 0) return undefined;
      const records = readFileSync(out, "utf8").split("\0");
      if (!records.includes(`o${SOURCE}`) || records.at(-2) !== ".") return undefined;
      unlinkSync(out);
    }
    try {
      renameSync(tmp, dir);
    } catch (err) {
      if (!existsSync(dir)) throw err; // another process was faster
    }
    return at(dir);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The files git would show, to notice one that comes or goes during a run. */
function names(root: string): string {
  return execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => file && lstatSync(join(root, file), { throwIfNoEntry: false }))
    .join("\0");
}

export type Check = {
  /** Also its folder in the cache. */
  name: string;
  /** The command and the folder it runs in, relative to the repo. */
  command: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** false: it can't be recorded, don't try. */
  recorded?: boolean;
};

/** What a check's folder holds: recordings, and the keys of passes that couldn't be recorded. */
const PASS = /^[\w-]+\.(reads\.gz|key)$/;

/** Not for ever, however often it is used: a test can break with the date alone. */
function valid(path: string): boolean {
  const stat = statSync(path, { throwIfNoEntry: false });
  return !!stat && Date.now() - (stat.birthtimeMs || stat.mtimeMs) < KEEP_MS;
}

/** The last used one first. */
function passes(dir: string) {
  return readdirSync(dir)
    .filter((name) => PASS.test(name))
    .map((name) => {
      const path = join(dir, name);
      return { path, used: statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 };
    })
    .sort((a, b) => b.used - a.used);
}

/** Removes what killed runs left behind. */
function tidy(dir: string) {
  for (const name of readdirSync(dir)) {
    if (!/^\.(building|recording)-|\.lock$/.test(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat && Date.now() - stat.mtimeMs > 86400_000)
      rmSync(path, { recursive: true, force: true });
  }
}

function keep(dir: string, name: string, data: string | Buffer) {
  const tmp = mkdtempSync(join(dir, ".building-"));
  try {
    writeFileSync(join(tmp, name), data);
    renameSync(join(tmp, name), join(dir, name));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  for (const [i, { path }] of passes(dir).entries())
    if (i >= KEEP || !valid(path)) rmSync(path, { force: true });
  tidy(dir);
}

function touch(path: string) {
  const now = new Date();
  utimesSync(path, now, now);
}

const head = ({ command, cwd }: Check, env: string) => JSON.stringify([VERSION, cwd, command, env]);

/** Nothing if a recording fits. Otherwise what is different from the one used last. */
export function difference(check: Check, dir: string, tree: Tree): string | undefined {
  const env = checkEnv(check.env);
  let first: string | undefined;
  for (const { path } of passes(dir)) {
    if (!path.endsWith(".gz") || !valid(path)) continue;
    let text: string;
    try {
      text = gunzipSync(readFileSync(path)).toString();
    } catch {
      continue; // just removed, or cut off by a crash
    }
    const end = text.indexOf("\n");
    const different =
      text.slice(0, end) === head(check, env.key)
        ? firstChange(text.slice(end + 1), tree, env.pass.PATH)
        : "the command, the environment or scripts/dev/recorded.ts";
    if (different === undefined) {
      touch(path);
      return undefined;
    }
    first ??= `${different} changed`;
  }
  return first ?? "no recording yet";
}

type Run = { code: number | null; signal: NodeJS.Signals | null };

/** `quiet`: prints everything at the end, for checks that run side by side. */
function run(command: string[], cwd: string, env: NodeJS.ProcessEnv, quiet: boolean) {
  return new Promise<Run>((resolve, reject) => {
    const [program = "", ...args] = command;
    const child = spawn(program, args, {
      cwd,
      env,
      stdio: ["ignore", quiet ? "pipe" : "inherit", quiet ? "pipe" : "inherit"],
    });
    const output: Buffer[] = [];
    child.stdout?.on("data", (data) => output.push(data));
    child.stderr?.on("data", (data) => output.push(data));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (quiet) process.stdout.write(Buffer.concat(output));
      resolve({ code, signal });
    });
  });
}

function failed({ command }: Check, { code, signal }: Run) {
  return new Error(`${command.join(" ")} failed (${signal ?? code})`);
}

/**
 * Runs the check under the recorder and keeps the recording. Returns why there is none, if so.
 * Throws when the check fails.
 */
export async function record(
  check: Check,
  dir: string,
  root: string,
  { program, library }: Recorder,
  quiet = false,
): Promise<string | undefined> {
  const { command, cwd } = check;
  const env = checkEnv(check.env);
  const tmp = mkdtempSync(join(dir, ".recording-"));
  try {
    const out = join(tmp, "reads");
    // now, if they are missing: the folders they are in mustn't change during the run
    for (const folder of OWN_FOLDERS) mkdirSync(join(root, folder), { recursive: true });
    // the file system's clock, which can be some milliseconds behind
    const now = () => {
      writeFileSync(out, "");
      return statSync(out).ctimeMs;
    };
    const made = now();
    const before = names(root);
    // It moves in steps of up to 10 ms: at the same time, those folders would count as changed.
    let since = now();
    while (since === made) since = now();
    const result = await run([program, out, library, ...command], join(root, cwd), env.pass, quiet);
    if (result.code === 125) return NO_RECORDER;
    if (result.code !== 0) throw failed(check, result);
    const records = readFileSync(out, "utf8").split("\0");
    const written = new Set<string>();
    for (const record of records)
      if (record[0] === "w" && inside(record.slice(1), root) && OWN_OUTPUT.test(record))
        written.add(dirname(record.slice(1)));
    if (written.size && names(root) !== before) return `files came or went ${MEANWHILE}`;
    const lines = describe(records, new Tree(root, since, written), env.pass.PATH);
    if (typeof lines === "string") return lines;
    const text = `${head(check, env.key)}\n${lines.join("\n")}`;
    keep(dir, `${hash(text)}.reads.gz`, gzipSync(text, { level: 1 }));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
const NO_RECORDER = "the recorder failed";

/** Holds a lock while `job` runs. `waited`: another process had it first. */
async function locked(path: string, job: (waited: boolean) => Promise<void>) {
  tidy(dirname(path));
  const fd = openSync(path, "a");
  try {
    const stdio = ["ignore", "inherit", "inherit", fd] as const;
    const free = spawnSync("flock", ["-n", "3"], { stdio: [...stdio] }).status === 0;
    if (!free) {
      // (not in sync: another group's checks may be running in this process)
      const [code] = await once(spawn("flock", ["3"], { stdio: [...stdio] }), "close");
      if (code !== 0) throw new Error(`flock failed (${code})`);
    }
    await job(!free);
  } finally {
    // Who waits for it gets the removed file's lock, who comes later finds the recording.
    rmSync(path, { force: true });
    closeSync(fd);
  }
}

/**
 * Returns a function that runs those of a group of checks that haven't passed yet with the same
 * files. `inputs`: the key of every file they could read, for a pass that can't be recorded.
 */
export function verifier(root: string, cache: string) {
  const tools = recorder(cache);
  if (!tools) console.log("The checks' reads can't be recorded here (it needs cc and seccomp).");
  let tree = new Tree(root);

  return async (group: string, checks: Check[], inputs: () => string, parallel = 1) => {
    const folder = ({ name }: Check) => {
      const dir = join(cache, "recorded", name);
      mkdirSync(dir, { recursive: true });
      return dir;
    };
    /** Nothing if it has passed with these files. */
    const why = (check: Check, key: () => string) => {
      const dir = folder(check);
      const reason =
        tools && check.recorded !== false ? difference(check, dir, tree) : "not recorded";
      if (!reason) return undefined;
      const marker = join(dir, `${key()}.key`);
      if (!valid(marker)) return reason;
      touch(marker);
    };
    let known: string | undefined;
    const key = () => {
      known ??= createHash("sha256").update(VERSION).update(inputs()).digest("hex");
      return known;
    };
    const waiting = () =>
      checks.flatMap((check) => {
        const reason = why(check, key);
        return reason ? [{ check, reason }] : [];
      });
    let todo = waiting();
    if (!todo.length) return console.log("Reused", group);
    const first = key();
    const unchanged = () => {
      known = undefined;
      if (key() !== first) throw new Error("Inputs changed during verification. Run again.");
    };

    const verify = async (check: Check, reason: string) => {
      const quiet = parallel > 1;
      console.log(`Running ${check.name} (${reason})`);
      if (tools && check.recorded !== false) {
        const problem = await record(check, folder(check), root, tools, quiet);
        if (!problem) return;
        if (problem !== NO_RECORDER) unchanged();
        // (the lists may not have that file: this pass counts for now only)
        if (problem.endsWith(MEANWHILE))
          return console.log(`${check.name} runs again next time: ${problem}`);
        console.log(`${check.name}: any change in the shared folders counts, as ${problem}`);
        if (problem !== NO_RECORDER) return keep(folder(check), `${first}.key`, "");
      }
      const result = await run(
        check.command,
        join(root, check.cwd),
        check.env ?? process.env,
        quiet,
      );
      if (result.code !== 0) throw failed(check, result);
      unchanged();
      keep(folder(check), `${first}.key`, "");
    };

    await locked(join(cache, "recorded", `${hash(group)}-${first}.lock`), async (waited) => {
      if (waited) {
        unchanged();
        tree = new Tree(root);
        todo = waiting();
      }
      const errors: unknown[] = [];
      const next = async () => {
        for (let job = todo.shift(); job; job = todo.shift())
          await verify(job.check, job.reason).catch((err) => errors.push(err));
      };
      await Promise.all(Array.from({ length: parallel }, next));
      tree = new Tree(root); // files may have changed while the checks ran
      if (errors.length) throw errors.length > 1 ? new AggregateError(errors) : errors[0];
    });
  };
}
