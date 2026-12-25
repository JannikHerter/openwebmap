// The merge train against a real Git remote in a temporary folder and a `gh` that answers from a file.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { afterFailure, type Car, nextCars, touches, workflowPaths } from "./merge-train.ts";

const root = join(import.meta.dirname, "../..");
const car = (number: number, group = ""): Car => ({
  number,
  title: "",
  branch: "",
  sha: `${number}`,
  group,
});

it("splits a failed train until one pull request has failed alone twice", () => {
  const groups = (cars: Car[]) =>
    [...(afterFailure(cars, "7") ?? [])].map(([{ number }, group]) => `${number} ${group}`);
  expect(groups([car(1), car(2), car(3)])).toEqual(["1 7-a", "2 7-a", "3 7-b"]);
  expect(groups([car(1), car(2)])).toEqual(["1 7-a-alone", "2 7-b-alone"]);
  expect(groups([car(1)])).toEqual(["1 7-alone"]);
  expect(groups([car(1, "7-alone")])).toEqual([]);
  // a half goes without the others, and before the new ones
  expect(
    nextCars([car(1), car(2, "7-b"), car(3, "7-a"), car(4, "7-a")]).map((c) => c.number),
  ).toEqual([3, 4]);
});

it("knows which workflows a change starts", () => {
  const read = (name: string) =>
    workflowPaths(readFileSync(join(root, ".github/workflows", name), "utf8"));
  expect(touches(["apps/web/src/a/b.ts"], read("web-e2e.yml"))).toBe(true);
  expect(touches(["apps/android/app/x.kt", "docs/a.md"], read("web-e2e.yml"))).toBe(false);
  expect(touches(["apps/android/app/x.kt"], read("android-ui.yml"))).toBe(true);
  expect(touches(["scripts/data/build-layers.sh"], read("region-data.yml"))).toBe(true);
  expect(
    touches(["scripts/data/build-offline.sh", "scripts/data/a.test.ts"], read("region-data.yml")),
  ).toBe(false);
  expect(touches(["scripts/data/regions.sh"], read("transit-import.yml"))).toBe(true);
});

// ---- the whole script ----

interface Pull {
  number: number;
  headRefName: string;
  headRefOid: string;
}
interface State {
  pulls: Pull[];
  /** commit → workflow → conclusion, null while it runs */
  runs: Record<string, Record<string, string | null>>;
  statuses: Record<string, string>;
  main: string;
  jobs?: { name: string; status: string; conclusion: string | null }[];
}

let folder = "";
let state: State;
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: join(folder, "work"),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

const GH = `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2), file = __dirname + "/state.json", s = JSON.parse(readFileSync(file, "utf8"));
appendFileSync(__dirname + "/calls", args.join(" ").replaceAll(/[0-9a-f]{40}/g, "SHA") + "\\n");
const answer = (x) => console.log(JSON.stringify(x));
const runs = (sha) => Object.entries(s.runs[sha] ?? {}).map(([name, conclusion], id) => ({ id, head_branch: "train/7", path: ".github/workflows/" + name, status: conclusion ? "completed" : "in_progress", conclusion, html_url: "url" }));
const path = (args[1] ?? "").replace("repos/o/r/", ""), field = (name) => args.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
if (args[0] === "pr") answer(s.pulls.map((p) => ({ title: "t", isDraft: false, isCrossRepository: false, labels: [{ name: "merge-train" }], ...p })));
else if (/^commits\\//.test(path)) answer([{ context: "merge train", description: s.statuses[path.split("/")[1]] ?? "" }]);
else if (/^actions\\/runs\\?/.test(path)) answer({ workflow_runs: runs(/head_sha=(\\w+)/.exec(path)[1]) });
else if (/^actions\\/runs\\/.*jobs/.test(path)) answer({ jobs: s.jobs ?? [] });
else if (/^actions\\/workflows/.test(path)) answer({ workflow_runs: [{ conclusion: s.main }] });
else if (/^statuses\\//.test(path)) { s.statuses[path.split("/")[1]] = field("description"); writeFileSync(file, JSON.stringify(s)); }
else if (args.includes("DELETE")) { s.pulls = s.pulls.filter((p) => p.number !== Number(path.split("/")[1])); writeFileSync(file, JSON.stringify(s)); }
`;

/** One step of the train; what it asked `gh` to do, without its questions. */
function step(): string[] {
  writeFileSync(join(folder, "bin/state.json"), JSON.stringify(state));
  writeFileSync(join(folder, "bin/calls"), "");
  execFileSync(process.execPath, ["scripts/ci/merge-train.ts"], {
    cwd: join(folder, "work"),
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      PATH: `${join(folder, "bin")}:${process.env.PATH}`,
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "7",
      GITHUB_STEP_SUMMARY: "",
    },
  });
  state = JSON.parse(readFileSync(join(folder, "bin/state.json"), "utf8")) as State;
  git("fetch", "-q", "--prune", "origin");
  return readFileSync(join(folder, "bin/calls"), "utf8")
    .split("\n")
    .filter((call) => / -X |^workflow run|^run cancel/.test(call))
    .map((call) => call.replace("--repo o/r ", "").replace(/ -f body=.*/, ""));
}

function commit(file: string, text: string): string {
  mkdirSync(join(folder, "work", file, ".."), { recursive: true });
  writeFileSync(join(folder, "work", file), text);
  git("add", "-A");
  git("commit", "-qm", file);
  return git("rev-parse", "HEAD");
}

function pull(number: number, file: string, text = "new\n"): Pull {
  git("checkout", "-q", "-B", `pr${number}`, "origin/main");
  const headRefOid = commit(file, text);
  git("push", "-qf", "origin", `pr${number}`);
  git("checkout", "-q", "main");
  state.runs[headRefOid] = { "ci.yml": "success" };
  return { number, headRefName: `pr${number}`, headRefOid };
}

const trains = () =>
  git("for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes/origin/train/");
const passed = (...workflows: string[]) => {
  state.runs[git("rev-parse", "origin/train/7")] = Object.fromEntries(
    workflows.map((name) => [name, "success"]),
  );
};

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "merge-train-"));
  for (const name of ["bin", "work"]) mkdirSync(join(folder, name));
  writeFileSync(join(folder, "bin/gh"), GH);
  chmodSync(join(folder, "bin/gh"), 0o755);
  writeFileSync(join(folder, "bin/package.json"), "{}");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(folder, "remote")]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.org");
  git("remote", "add", "origin", join(folder, "remote"));
  cpSync(join(root, ".github/workflows"), join(folder, "work/.github/workflows"), {
    recursive: true,
  });
  cpSync(join(root, "scripts/ci/merge-train.ts"), join(folder, "work/scripts/ci/merge-train.ts"));
  commit("a.txt", "a\n");
  git("push", "-q", "-u", "origin", "main");
  state = { pulls: [], runs: {}, statuses: {}, main: "success" };
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it("tests two pull requests together, and main becomes the commit that was tested", () => {
  state.pulls = [pull(1, "apps/web/x.ts"), pull(2, "docs/y.md")];
  expect(step()).toEqual([
    "workflow run ci.yml --ref train/7 -f train_base=SHA",
    "workflow run web-e2e.yml --ref train/7",
  ]);
  const tested = git("rev-parse", "origin/train/7");
  expect(git("log", "--first-parent", "--format=%s", "origin/main..origin/train/7")).toBe(
    "Merge pull request #2 from o/pr2\nMerge pull request #1 from o/pr1",
  );

  state.runs[tested] = { "ci.yml": "success", "web-e2e.yml": null };
  expect(step()).toEqual([]);
  // the other run is over but for the job that wakes the train
  state.jobs = [
    { name: "web-e2e", status: "completed", conclusion: "success" },
    { name: "train", status: "in_progress", conclusion: null },
  ];
  // GitHub still lists the two as open: they don't go again
  expect(step()).toEqual(["workflow run ci.yml --ref main"]);
  expect(git("rev-parse", "origin/main")).toBe(tested);
  expect(trains()).toBe("");

  // had the script stopped right after moving main, the next look finishes: main's CI, no new test
  git("push", "-q", "origin", `${tested}:refs/heads/train/7`);
  expect(step()).toEqual(["workflow run ci.yml --ref main"]);
  expect(trains()).toBe("");
}, 60_000);

it("splits a train that failed and takes the pull request off that fails alone", () => {
  state.pulls = [pull(1, "docs/x.md"), pull(2, "docs/y.md")];
  const [first, second] = state.pulls.map((p) => p.headRefOid) as [string, string];
  const before = git("rev-parse", "origin/main");
  step();
  state.runs[git("rev-parse", "origin/train/7")] = { "ci.yml": "failure" };
  step(); // and #1 departs alone
  expect(git("log", "--first-parent", "--format=%s", "origin/main..origin/train/7")).toBe(
    "Merge pull request #1 from o/pr1",
  );
  expect(state.statuses[second]).toContain("(group 7-b-alone)");
  state.runs[git("rev-parse", "origin/train/7")] = { "ci.yml": "failure" };
  expect(step()).toContain("api repos/o/r/issues/1/labels/merge-train -X DELETE");
  expect(state.statuses[first]).toContain("twice");
  expect(git("log", "--first-parent", "--format=%s", "origin/main..origin/train/7")).toBe(
    "Merge pull request #2 from o/pr2",
  );
  expect(git("rev-parse", "origin/main")).toBe(before);
}, 60_000);

it("merges one by one when main has moved, and never a commit it hasn't tested", () => {
  state.pulls = [pull(1, "docs/x.md"), pull(2, "docs/y.md")];
  step();
  commit("b.txt", "by hand\n");
  git("push", "-q", "origin", "main");
  passed("ci.yml");
  expect(step().filter((call) => call.includes("/merge "))).toEqual([
    "api repos/o/r/pulls/1/merge -X PUT -f merge_method=merge -f sha=SHA",
    "api repos/o/r/pulls/2/merge -X PUT -f merge_method=merge -f sha=SHA",
  ]);

  // a new commit during the test: nothing is merged, the train is made anew
  passed("ci.yml");
  state.pulls = [pull(1, "docs/x.md", "newer\n"), ...state.pulls.slice(1)];
  const main = git("rev-parse", "origin/main");
  expect(step().filter((call) => call.includes("/merge "))).toEqual([]);
  expect(git("rev-parse", "origin/main")).toBe(main);
}, 60_000);

it("leaves out what can't go along", () => {
  const [red, flow, data, waits, conflict, twin] = [
    pull(1, "docs/x.md"),
    pull(2, ".github/workflows/new.yml"),
    pull(3, "scripts/data/regions.sh"),
    pull(4, "docs/z.md"),
    pull(5, "a.txt", "one\n"),
    pull(6, "a.txt", "other\n"),
  ] as [Pull, Pull, Pull, Pull, Pull, Pull];
  state.runs[red.headRefOid] = { "ci.yml": "failure" };
  state.runs[data.headRefOid] = { "ci.yml": "success", "transit-import.yml": "skipped" };
  state.runs[waits.headRefOid] = { "ci.yml": null };
  state.pulls = [red, flow, data, waits, conflict, twin];
  step();
  // the last one waits for the train after this one
  expect(state.pulls.map((p) => p.number)).toEqual([4, 5, 6]);
  expect(git("log", "--first-parent", "--format=%s", "origin/main..origin/train/7")).toBe(
    "Merge pull request #5 from o/pr5",
  );
}, 60_000);

it("stays while main is red", () => {
  state.pulls = [pull(1, "docs/x.md")];
  state.main = "failure";
  expect(step()).toEqual([]);
  expect(trains()).toBe("");
}, 60_000);
