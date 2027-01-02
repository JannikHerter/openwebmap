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
import {
  afterFailure,
  type Car,
  inOrder,
  nextCars,
  refusal,
  touches,
  workflowPaths,
} from "./merge-train.ts";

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

it("puts a pull request behind those whose commits it contains", () => {
  const inside: Record<number, number[]> = { 1: [3], 4: [9], 5: [4] };
  const { ready, left } = inOrder(
    [car(1, "7-b"), car(2), car(3, "7-a"), car(4), car(5)],
    ({ number }) => inside[number] ?? [],
  );
  // and #1 doesn't go as the other half of a failed train while #3 is in the first
  expect(ready.map((c) => `${c.number}${c.group}`)).toEqual(["2", "37-a", "1"]);
  expect([...left].map(([c, below]) => [c.number, below])).toEqual([
    [4, 9],
    [5, 4],
  ]);
});

it("quotes what GitHub said", () => {
  const merge = "gh: Repository rule violations found\n\n5 of 5 required.\n\n (HTTP 405)\n";
  expect(refusal({ stderr: merge })).toBe(
    "Repository rule violations found 5 of 5 required. (HTTP 405)",
  );
  const push = `remote: error: GH013: Repository rule violations found for refs/heads/main.        
remote: Review all repository rules at https://github.com/o/r/rules?ref=refs%2Fheads%2Fmain        
remote: 
remote: - 5 of 5 required status checks are expected.        
To https://github.com/o/r
 ! [remote rejected] 7a1 -> main (push declined due to repository rule violations)
error: failed to push some refs`;
  expect(refusal({ stderr: push })).toBe(
    "GH013: Repository rule violations found for refs/heads/main. 5 of 5 required status checks are expected.",
  );
  expect(refusal(new Error("no gh"))).toBe("no gh");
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
  // A later match can include a file again, and each file starts afresh.
  const paths = ["apps/**", "!apps/*.ts", "apps/build.ts"];
  expect(touches(["apps/test.ts", "docs/build.ts"], paths)).toBe(false);
  expect(touches(["apps/test.ts", "apps/build.ts"], paths)).toBe(true);
});

// ---- the whole script ----

interface Pull {
  number: number;
  headRefName: string;
  headRefOid: string;
  baseRefName?: string;
  /** false: open, but without the label */
  label?: false;
}
interface State {
  pulls: Pull[];
  /** commit → workflow → conclusion, null while it runs */
  runs: Record<string, Record<string, string | null>>;
  statuses: Record<string, string>;
  main: string;
  /** a pull request in a stack: number and state of the stack's, from the bottom */
  stacks?: Record<number, [number, string][]>;
  /** what GitHub answers instead of merging a pull request */
  refuses?: Record<number, string>;
  /** what GitHub answers instead of taking the label off a pull request */
  keeps?: Record<number, string>;
  comments?: string[];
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
const number = Number(path.split("/")[1]), save = () => writeFileSync(file, JSON.stringify(s));
const fail = (message) => { console.error("gh: " + message); process.exit(1); };
if (args[0] === "pr") answer(s.pulls.map((p) => ({ title: "t", baseRefName: "main", isDraft: false, isCrossRepository: false, labels: p.label === false ? [] : [{ name: "merge-train" }], ...p })));
else if (path === "graphql") {
  const n = Number(field("number")), stack = s.stacks?.[n], nodes = stack?.map(([number, state], i) => ({ position: i + 1, pullRequest: { number, state } }));
  answer({ data: { repository: { pullRequest: { state: "OPEN", baseRefName: s.pulls.find((p) => p.number === n)?.baseRefName ?? "main",
    stackEntry: stack ? { position: nodes.find((e) => e.pullRequest.number === n).position } : null, stack: stack ? { entries: { nodes } } : null } } } });
}
else if (/\\/merge$/.test(path)) { if (s.stacks?.[number]) fail("Merging stacked PRs via this endpoint is not supported. Use the asynchronous merge endpoint instead. (HTTP 403)"); if (s.refuses?.[number]) fail(s.refuses[number]); }
else if (/\\/merge-async$/.test(path)) answer({ status: "pending", details: { uuid: "u-1", message: "queued" } });
else if (/\\/merge-async\\/u-1$/.test(path)) answer(s.refuses?.[number] ? { status: "failed", details: { message: s.refuses[number] } } : { status: "merged", details: { message: "merged", sha: "x" } });
else if (/\\/comments$/.test(path)) { (s.comments ??= []).push("#" + number + " " + field("body")); save(); }
else if (/^commits\\//.test(path)) answer([{ context: "merge train", description: s.statuses[path.split("/")[1]] ?? "" }]);
else if (/^actions\\/runs\\?/.test(path)) answer({ workflow_runs: runs(/head_sha=(\\w+)/.exec(path)[1]) });
else if (/^actions\\/runs\\/.*jobs/.test(path)) answer({ jobs: s.jobs ?? [] });
else if (/^actions\\/workflows/.test(path)) answer({ workflow_runs: [{ conclusion: s.main }] });
else if (/^statuses\\//.test(path)) { s.statuses[path.split("/")[1]] = field("description"); save(); }
else if (args.includes("DELETE")) { if (s.keeps?.[number]) fail(s.keeps[number]); s.pulls = s.pulls.filter((p) => p.number !== number); save(); }
`;

// GitHub's rules for main: a push may bring one merge of a pull request that has passed its checks. The checks of the
// train itself don't count, as a workflow_dispatch has started them.
const RULES = `#!/bin/sh
[ "$1" = refs/heads/main ] || exit 0
case $2 in *[!0]*) ;; *) exit 0 ;; esac
[ "$(git merge-base "$2" "$3")" = "$2" ] || exit 0
[ "$(git rev-list --first-parent --count "$2..$3")" = 1 ] && exit 0
echo "error: GH013: Repository rule violations found for refs/heads/main." >&2
echo "- 5 of 5 required status checks are expected." >&2
exit 1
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

function pull(number: number, file: string, text = "new\n", from = "origin/main"): Pull {
  git("checkout", "-q", "-B", `pr${number}`, from);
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
  writeFileSync(join(folder, "bin/sleep"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(folder, "bin/package.json"), "{}");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(folder, "remote")]);
  mkdirSync(join(folder, "remote/hooks"), { recursive: true });
  writeFileSync(join(folder, "remote/hooks/update"), RULES, { mode: 0o755 });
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

it("goes on when somebody has taken the label off meanwhile, and stops at any other error", () => {
  const red = pull(1, "docs/x.md");
  state.runs[red.headRefOid] = { "ci.yml": "failure" };
  state.pulls = [red, pull(2, "docs/y.md")];
  state.keeps = { 1: "Not Found (HTTP 404)" };
  expect(step).toThrow("Not Found");
  expect(trains()).toBe("");

  state.keeps = { 1: "Label does not exist (HTTP 404)" };
  step();
  expect(state.statuses[red.headRefOid]).toContain("ci.yml failed");
  expect(state.comments).toBeUndefined();
  expect(git("log", "--first-parent", "--format=%s", "origin/main..origin/train/7")).toBe(
    "Merge pull request #2 from o/pr2",
  );
}, 60_000);

it("stays while main is red", () => {
  state.pulls = [pull(1, "docs/x.md")];
  state.main = "failure";
  expect(step()).toEqual([]);
  expect(trains()).toBe("");
}, 60_000);

/** A tested train with these, and main that somebody has moved by hand. */
function mainMoves(...pulls: Pull[]): void {
  state.pulls = pulls;
  step();
  commit("b.txt", "by hand\n");
  git("push", "-q", "origin", "main");
  passed("ci.yml");
}
const merges = (calls: string[]) =>
  calls.filter((call) => /\/merge(-async)? /.test(call)).map((call) => call.split(" ")[1]);

it("goes on with the merges that are left when it stopped between two", () => {
  state.pulls = [pull(1, "docs/x.md"), pull(2, "docs/y.md")];
  step();
  passed("ci.yml");
  const tested = git("rev-parse", "origin/train/7");
  git("push", "-q", "origin", `${tested}^:refs/heads/main`);
  state.pulls = state.pulls.slice(1);
  expect(step()).toEqual(["workflow run ci.yml --ref main"]);
  expect(git("rev-parse", "origin/main")).toBe(tested);
}, 60_000);

it("merges the bottom of a stack the way GitHub wants it", () => {
  mainMoves(pull(1, "docs/x.md"), pull(2, "docs/y.md"));
  // the layer below has landed, the one above is open
  state.stacks = {
    1: [
      [8, "MERGED"],
      [1, "OPEN"],
      [9, "OPEN"],
    ],
  };
  const calls = step();
  expect(calls).toContain(
    "api repos/o/r/pulls/1/merge-async -X PUT -f merge_method=merge -f sha=SHA -f merge_action=direct_merge",
  );
  expect(merges(calls)).toEqual(["repos/o/r/pulls/1/merge-async", "repos/o/r/pulls/2/merge"]);
  expect(state.comments).toBeUndefined();
}, 60_000);

it("never merges a stack's open lower layer along, and quotes GitHub", () => {
  const first = pull(1, "docs/x.md");
  const [second, third] = [pull(2, "docs/y.md"), pull(3, "docs/z.md")];
  mainMoves(first, second, third, pull(4, "docs/w.md", "new\n", second.headRefOid));
  state.stacks = {
    1: [
      [8, "OPEN"],
      [1, "OPEN"],
    ],
    3: [[3, "OPEN"]],
  };
  state.refuses = { 2: "Pull Request has a problem (HTTP 405)", 3: "The stack isn't linear" };
  expect(new Set(merges(step()))).toEqual(
    new Set(["repos/o/r/pulls/2/merge", "repos/o/r/pulls/3/merge-async"]),
  );
  const said = (number: number) => state.comments?.find((text) => text.startsWith(`#${number} `));
  expect(said(1)).toContain("#8 below it in its stack is still open");
  expect(said(2)).toContain('GitHub didn\'t merge it: "Pull Request has a problem (HTTP 405)"');
  expect(said(3)).toContain("GitHub didn't merge it: \"The stack isn't linear\"");
  // it would bring the commits of #2
  expect(said(4)).toContain("it contains the commits of #2");
  expect(state.pulls).toEqual([]);
}, 60_000);

it("keeps a pull request that builds on another open one behind it", () => {
  const below = pull(5, "docs/x.md");
  const above = pull(1, "docs/y.md", "new\n", below.headRefOid);
  const layer = { ...pull(6, "docs/z.md", "new\n", below.headRefOid), baseRefName: "pr5" };
  state.pulls = [above, { ...below, label: false }, layer];
  expect(step().filter((call) => call.startsWith("workflow"))).toEqual([]);
  expect(trains()).toBe("");
  expect(state.statuses[above.headRefOid]).toContain("waits for #5: it contains the commits");
  expect(state.statuses[layer.headRefOid]).toContain("waits for #5, the pull request below it");
  // it still waits: GitHub isn't told twice
  step();
  expect(readFileSync(join(folder, "bin/calls"), "utf8")).not.toContain("/statuses/SHA -f");
  // with the label on both they go together, the lower one first
  state.pulls = [above, below];
  step();
  expect(git("log", "--first-parent", "--format=%s", "origin/main..origin/train/7")).toBe(
    "Merge pull request #1 from o/pr1\nMerge pull request #5 from o/pr5",
  );
}, 60_000);
