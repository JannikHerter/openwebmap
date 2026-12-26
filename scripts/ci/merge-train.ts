// The merge train: tests finished pull requests together and merges them (docs/development.md#merge-train).
// .github/workflows/merge-train.yml runs it whenever something may have changed: a pull request got
// the label `merge-train`, or a run of one of the test workflows ended. Each time it looks at what is
// there and does the next step, so an event that is missed or comes twice does no harm:
//
// - A train is on its way (a branch `train/<number>`): when its tests have passed, main moves
//   to exactly the commit they tested, merge by merge. When one has failed, the train is split in two, and each
//   half goes alone next. A pull request that fails alone loses the label.
// - Otherwise the pull requests with the label are merged into a new branch `train/<number>`, on top
//   of main, and the tests are started on it.
//
// What it has to remember about a pull request is in the commit status `merge train` of its newest
// commit, so a new push starts afresh.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

export const LABEL = "merge-train";
/** Pull requests in one train. ci.yml's budgets look back 9 commits for main's numbers. */
export const MAX_CARS = 6;
/** The trial builds of the data scripts take too long for a train: a pull request brings its own. */
const OWN_RUNS = ["region-data.yml", "transit-import.yml", "dev-routing.yml"];
const STATUS = "merge train";

export interface Car {
  number: number;
  title: string;
  branch: string;
  sha: string;
  /** the group it goes with after a train that failed, "" for a new one */
  group: string;
  /** what its commit status `merge train` says */
  note?: string;
}

/** Who goes next: the first half that is left of a failed train, alone, or else the new ones. */
export function nextCars(waiting: Car[]): Car[] {
  const groups = [...new Set(waiting.map((car) => car.group).filter(Boolean))].sort();
  return waiting.filter((car) => car.group === (groups[0] ?? "")).slice(0, MAX_CARS);
}

/**
 * The cars with those first whose commits others contain. Merging one merges every pull request whose
 * commits it contains, so one goes only behind those: `left` can't go, as one of them isn't here.
 */
export function inOrder(
  cars: Car[],
  contains: (car: Car) => number[],
): { ready: Car[]; left: Map<Car, number> } {
  const ready: Car[] = [];
  const left = new Map(cars.map((car) => [car, contains(car)]));
  const missing = (car: Car) =>
    left.get(car)?.find((number) => !ready.some((other) => other.number === number));
  for (;;) {
    const next = [...left.keys()].find((car) => missing(car) === undefined);
    if (!next) break;
    // a half of a failed train goes alone: one that builds on another half goes after it, as a new one
    const below = ready.filter((car) => left.get(next)?.includes(car.number));
    ready.push(below.every((car) => car.group === next.group) ? next : { ...next, group: "" });
    left.delete(next);
  }
  return { ready, left: new Map([...left.keys()].map((car) => [car, missing(car) ?? 0])) };
}

/** What GitHub said when `gh` or `git push` failed: its message, without Git's hints around it. */
export function refusal(error: unknown): string {
  const text = String((error as { stderr?: unknown }).stderr || (error as Error).message);
  // (GitHub's reason can be some lines below the first)
  const gh = /^gh: (.*)/ms.exec(text)?.[1]?.replace(/\s+/g, " ").trim();
  const lines = text.split("\n").map((line) => line.trim());
  const said =
    gh ||
    lines
      .filter((line) => /^remote: (error: |- )/.test(line))
      .map((line) => line.replace(/^remote: (error: |- )/, ""))
      .join(" ");
  return said || lines.find((line) => line.startsWith("! [")) || lines[0] || "no reason given";
}

/** The groups of a failed train's cars: two halves; undefined for one that has failed alone twice. */
export function afterFailure(cars: Car[], train: string): Map<Car, string> | undefined {
  const [only] = cars;
  // A test may fail by chance: one alone gets a second try, a half gets it by being split.
  if (cars.length === 1 && only)
    return only.group.endsWith("-alone") ? undefined : new Map([[only, `${train}-alone`]]);
  const half = Math.ceil(cars.length / 2);
  return new Map(
    cars.map((car, index) => [
      car,
      `${train}-${index < half ? "a" : "b"}${cars.length <= 2 ? "-alone" : ""}`,
    ]),
  );
}

/** The `paths:` of a workflow, the way this repository writes them: its first list. */
export function workflowPaths(yaml: string): string[] {
  const lines = yaml.split("\n");
  const start = lines.findIndex((line) => /^ +paths:( &\w+)?$/.test(line));
  if (start < 0) throw new Error("no paths");
  const paths: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^ +- "?([^"]+)"?$/.exec(line)?.[1];
    if (item) paths.push(item);
    else if (!/^ +#/.test(line)) break;
  }
  return paths;
}

/** Whether a workflow with these `paths:` runs for a change of these files. */
export function touches(files: string[], paths: string[]): boolean {
  return files.some((file) => {
    let hit = false;
    for (const path of paths) {
      const not = path.startsWith("!");
      const glob = not ? path.slice(1) : path;
      const source = glob
        .split(/(\*\*|\*)/)
        .map((part) =>
          part === "**"
            ? ".*"
            : part === "*"
              ? "[^/]*"
              : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"),
        )
        .join("");
      if (new RegExp(`^${source}$`).test(file)) hit = !not;
    }
    return hit;
  });
}

interface Run {
  id: number;
  event: string;
  head_branch: string;
  path: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}

/** The newest run of a workflow that did something (a label it doesn't want skips all its jobs). */
export function lastRun(runs: Run[], workflow: string, branch?: string): Run | undefined {
  return runs
    .filter(
      (run) => run.path.split("@")[0]?.endsWith(`/${workflow}`) && run.conclusion !== "skipped",
    )
    .filter((run) => !branch || run.head_branch === branch)
    .sort((a, b) => b.id - a.id)[0];
}

// ---- GitHub and Git ----

// (without `stdio`, Node prints what a command says on stderr and also gives it to the error)
const run = (command: string, args: string[]) =>
  execFileSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, input: "" }).trim();
const git = (...args: string[]) => run("git", args);
const succeeds = (action: () => unknown): boolean => {
  try {
    action();
    return true;
  } catch {
    return false;
  }
};
const repo = process.env.GITHUB_REPOSITORY ?? "";
const api = <T>(path: string, ...args: string[]): T => {
  const out = run("gh", ["api", `repos/${repo}/${path}`, ...args]);
  return (out ? JSON.parse(out) : undefined) as T;
};
const runUrl = `https://github.com/${repo}/actions/runs/${process.env.GITHUB_RUN_ID ?? ""}`;

function say(text: string): void {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`);
}

function setStatus(
  car: Car,
  state: "pending" | "success" | "failure",
  description: string,
  url = runUrl,
): void {
  api(
    `statuses/${car.sha}`,
    "-f",
    `state=${state}`,
    "-f",
    `context=${STATUS}`,
    "-f",
    `description=${description.slice(0, 140)}`,
    "-f",
    `target_url=${url}`,
  );
}

/** It keeps the label and goes when what it waits for is there. */
function waits(car: Car, why: string): void {
  if (car.note !== why.slice(0, 140)) setStatus(car, "pending", why);
  say(`#${car.number} ${why}`);
}

function takeOff(car: Car, why: string, url = runUrl): void {
  setStatus(car, "failure", why, url);
  try {
    api(`issues/${car.number}/labels/${LABEL}`, "-X", "DELETE");
  } catch (error) {
    // (a missing pull request or permission is a 404 too: "Not Found")
    if (refusal(error) !== "Label does not exist (HTTP 404)") throw error;
    // somebody took it off since this step listed the pull requests, and needs no comment on how to go on
    say(`#${car.number} has lost its label meanwhile: ${why}`);
    return;
  }
  const body = `Off the merge train: ${why} (${url}). Set the label \`${LABEL}\` again when that is solved.`;
  api(`issues/${car.number}/comments`, "-f", `body=${body}`);
  say(`#${car.number} is off the train: ${why}`);
}

const pathsOf = (workflow: string) =>
  workflowPaths(readFileSync(`.github/workflows/${workflow}`, "utf8"));
const runsOf = (sha: string) =>
  api<{ workflow_runs: Run[] }>(`actions/runs?head_sha=${sha}&per_page=100`).workflow_runs;

/** The tests of a train: the required ones, and those whose `paths:` it touches. */
function testsFor(files: string[]): string[] {
  const read = (name: string) => readFileSync(`.github/workflows/${name}`, "utf8");
  return [
    "ci.yml",
    ...["web-e2e.yml", "android-ui.yml"].filter((name) =>
      touches(files, workflowPaths(read(name))),
    ),
  ];
}

const changedFiles = (from: string, to: string) =>
  git("diff", "--name-only", "--no-renames", from, to).split("\n").filter(Boolean);

interface Pull {
  number: number;
  title: string;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  labels: { name: string }[];
}

const openPulls = () =>
  JSON.parse(
    run("gh", [
      "pr",
      "list",
      "--repo",
      repo,
      "--limit",
      "500",
      "--json",
      "number,title,baseRefName,headRefName,headRefOid,isDraft,isCrossRepository,labels",
    ]),
  ) as Pull[];

/** The pull requests with the label, whatever their base. */
function labelled(pulls: Pull[]): (Car & { base: string })[] {
  return (
    pulls
      // (not `--label`: that asks GitHub's search, which knows a new label only later)
      .filter((pull) => pull.labels.some((label) => label.name === LABEL))
      .filter((pull) => !pull.isDraft && !pull.isCrossRepository)
      .sort((a, b) => a.number - b.number)
      .map((pull) => {
        const statuses = api<{ context: string; description: string }[]>(
          `commits/${pull.headRefOid}/statuses?per_page=100`,
        );
        const note = statuses.find((status) => status.context === STATUS)?.description ?? "";
        return {
          number: pull.number,
          title: pull.title,
          base: pull.baseRefName,
          branch: pull.headRefName,
          sha: pull.headRefOid,
          group: /\(group ([\w-]+)\)/.exec(note)?.[1] ?? "",
          note,
        };
      })
  );
}

/** Merges the pull requests that can go into a new train and starts its tests. */
function depart(main: string): void {
  const pulls = openPulls();
  const passed = labelled(pulls).filter((car) => {
    // it has just arrived, and GitHub hasn't marked it as merged yet
    if (succeeds(() => git("merge-base", "--is-ancestor", car.sha, main))) return false;
    if (car.base !== "main") {
      const below = pulls.find((pull) => !pull.isCrossRepository && pull.headRefName === car.base);
      waits(
        car,
        below
          ? `waits for #${below.number}, the pull request below it in its stack`
          : `waits for the base main: its base is ${car.base}`,
      );
      return false;
    }
    const files = changedFiles(git("merge-base", main, car.sha), car.sha);
    // GitHub refuses a push with the workflow's token that changes a workflow
    if (files.some((file) => file.startsWith(".github/workflows/"))) {
      takeOff(car, "it changes a workflow, which only you may merge: do it by hand");
      return false;
    }
    const runs = runsOf(car.sha);
    for (const workflow of [
      "ci.yml",
      ...OWN_RUNS.filter((name) => touches(files, pathsOf(name))),
    ]) {
      const last = lastRun(runs, workflow);
      if (last?.conclusion === "success") continue;
      if (last?.conclusion === "failure")
        takeOff(car, `${workflow} failed on its newest commit`, last.html_url);
      else if (last || workflow === "ci.yml") waits(car, `waits for its own run of ${workflow}`);
      else
        takeOff(
          car,
          `it needs a run of ${workflow} first: set ready-to-merge, and this label when that has passed`,
        );
      return false;
    }
    return true;
  });
  const contained = new Map(
    passed.map((car) => {
      const commits = new Set(git("rev-list", `${main}..${car.sha}`).split("\n"));
      const others = pulls.filter((pull) => pull.headRefOid !== car.sha);
      const inside = others.filter((pull) => commits.has(pull.headRefOid));
      return [car.number, inside.map((pull) => pull.number)];
    }),
  );
  const contains = (car: Car) => contained.get(car.number) ?? [];
  const { ready, left } = inOrder(passed, contains);
  for (const [car, below] of left)
    waits(car, `waits for #${below}: it contains the commits of that open pull request`);

  let head = main;
  const cars: Car[] = [];
  for (const car of nextCars(ready)) {
    const below = contains(car).find((number) => !cars.some((other) => other.number === number));
    if (below) {
      waits(car, `waits for #${below}: it contains the commits of that open pull request`);
      continue;
    }
    let tree: string;
    try {
      tree = git("merge-tree", "--write-tree", head, car.sha).split("\n")[0] ?? "";
    } catch {
      if (cars.length === 0 || !succeeds(() => git("merge-tree", "--write-tree", main, car.sha)))
        takeOff(car, "it conflicts with main");
      else
        say(
          `#${car.number} conflicts with another pull request in this train and takes the next one`,
        );
      continue;
    }
    head = git(
      "commit-tree",
      tree,
      "-p",
      head,
      "-p",
      car.sha,
      "-m",
      `Merge pull request #${car.number} from ${repo.split("/")[0]}/${car.branch}`,
      "-m",
      car.title,
    );
    cars.push(car);
  }
  if (cars.length === 0) {
    say("No pull request is ready for a train.");
    return;
  }

  const name = `train/${process.env.GITHUB_RUN_ID}`;
  git("push", "origin", `${head}:refs/heads/${name}`);
  for (const test of testsFor(changedFiles(main, head)))
    startTest(test, name, test === "ci.yml" ? main : "");
  const list = cars.map((car) => `#${car.number}`).join(", ");
  for (const car of cars)
    setStatus(
      car,
      "pending",
      `tested in ${name}: ${list}${car.group ? ` (group ${car.group})` : ""}`,
    );
  say(`${name} is on its way with ${list}.`);
}

const startTest = (workflow: string, ref: string, base = "") =>
  run("gh", [
    "workflow",
    "run",
    workflow,
    "--repo",
    repo,
    "--ref",
    ref,
    ...(base ? ["-f", `train_base=${base}`] : []),
  ]);

/** The merges of a train, oldest first, from its commits. */
function carsOf(head: string, base: string): Car[] {
  const waiting = new Map(
    labelled(openPulls())
      .filter((car) => car.base === "main")
      .map((car) => [car.number, car]),
  );
  return git("log", "--first-parent", "--reverse", "--format=%P%x09%s", `${base}..${head}`)
    .split("\n")
    .map((line) => {
      const [parents = "", subject = ""] = line.split("\t");
      const number = Number(/^Merge pull request #(\d+) /.exec(subject)?.[1]);
      const sha = parents.split(" ")[1] ?? "";
      const now = waiting.get(number);
      return now?.sha === sha ? now : { number, sha, title: "", branch: "", group: "gone" };
    });
}

/**
 * The last job of a train's test runs, `train`, starts this script, as GitHub sends no event for the end of a
 * run that a workflow's token has started. So the run counts as over when all its other jobs are.
 */
function settled(run: Run | undefined): Run | undefined {
  if (!run || run.conclusion === "success") return run;
  const { jobs } = api<{ jobs: { name: string; status: string; conclusion: string | null }[] }>(
    `actions/runs/${run.id}/jobs?per_page=100`,
  );
  const tests = jobs.filter((job) => job.name !== "train");
  // (a workflow GitHub refuses to start fails without a job)
  if (tests.length === 0) return run;
  if (run.status !== "completed" && tests.length === jobs.length) return run;
  if (tests.some((job) => job.status !== "completed")) return run;
  const passed = tests.every((job) => ["success", "skipped"].includes(job.conclusion ?? ""));
  return { ...run, status: "completed", conclusion: passed ? "success" : "failure" };
}

/** Looks after the train on `name`. True when it has left the track. */
function follow(name: string, head: string, main: string): boolean {
  const base = git("merge-base", main, head);
  if (base === head) {
    // it has arrived, and the script stopped after that
    if (!lastRun(runsOf(head), "ci.yml", "main")) startTest("ci.yml", "main");
    git("push", "origin", "--delete", name);
    return true;
  }
  const cars = carsOf(head, base);
  const all = runsOf(head);
  const runs = testsFor(changedFiles(base, head)).map((test) => ({
    test,
    run: settled(lastRun(all, test)),
  }));
  const failed = runs.find(
    ({ run }) => run?.status === "completed" && run.conclusion !== "success",
  )?.run;

  if (cars.some((car) => car.group === "gone")) {
    say(`${name}: a pull request got a new commit or lost its label. The others take a new train.`);
  } else if (failed) {
    const groups = afterFailure(cars, name.split("/")[1] ?? "");
    for (const car of cars) {
      const group = groups?.get(car);
      if (group)
        setStatus(
          car,
          "pending",
          `${name} failed, tested in a smaller one next (group ${group})`,
          failed.html_url,
        );
      else takeOff(car, "its tests failed on top of main, twice", failed.html_url);
    }
    say(`${name} failed: ${failed.html_url}`);
  } else if (runs.some(({ run }) => run?.status !== "completed")) {
    // GitHub shows a run some seconds after its start. One that never came is started again.
    const age = Date.now() / 1000 - Number(git("log", "-1", "--format=%ct", head));
    for (const { test, run: found } of runs)
      if (!found && age > 600) startTest(test, name, test === "ci.yml" ? base : "");
    say(`${name} is still being tested.`);
    return false;
  } else {
    arrive(
      name,
      head,
      main,
      cars,
      runs.map(({ test }) => test),
    );
  }
  for (const { run: test } of runs)
    if (test && test.status !== "completed")
      succeeds(() => run("gh", ["run", "cancel", `${test.id}`, "--repo", repo]));
  git("push", "origin", "--delete", name);
  return true;
}

/**
 * Moves main to the tested commit, one merge at a time, and says how many of them it took. Not in one push: GitHub
 * doesn't count checks of a `workflow_dispatch` run for main's rules, so to them the tested commit has none.
 * But it lets a merge of main with a pull request that has passed its own checks through without any
 * (https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks).
 */
function pushMerges(merges: string[], main: string): number {
  // somebody has merged by hand
  if (!succeeds(() => git("merge-base", "--is-ancestor", main, merges.at(-1) ?? main))) return 0;
  let at = main;
  for (const [index, merge] of merges.entries()) {
    const push = () => git("push", "origin", `${merge}:refs/heads/main`);
    if (!succeeds(push)) {
      // or does so right now
      if (!git("ls-remote", "origin", "refs/heads/main").startsWith(at)) return index;
      // right after another merge GitHub may still be busy with main
      run("sleep", ["5"]);
      try {
        push();
      } catch (error) {
        say(`::warning::GitHub refused a tested merge: ${refusal(error)}`);
        return index;
      }
    }
    at = merge;
  }
  return merges.length;
}

/** Merges a pull request on GitHub, by main's rules. Why it couldn't, or undefined when it is merged. */
function mergeOnGitHub(car: Car): string | undefined {
  const [owner = "", name = ""] = repo.split("/");
  const query = `query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) { pullRequest(number: $number) {
      state baseRefName stackEntry { position }
      stack { entries(first: 100) { nodes { position pullRequest { number state } } } }
    } }
  }`;
  try {
    const { data } = JSON.parse(
      run("gh", [
        "api",
        "graphql",
        "-f",
        `query=${query}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-F",
        `number=${car.number}`,
      ]),
    ) as {
      data: {
        repository: {
          pullRequest: {
            state: string;
            baseRefName: string;
            stackEntry: { position: number } | null;
            stack: {
              entries: {
                nodes: { position: number; pullRequest: { number: number; state: string } }[];
              };
            } | null;
          };
        };
      };
    };
    const { state, baseRefName, stack, stackEntry } = data.repository.pullRequest;
    if (state === "MERGED") return undefined;
    if (baseRefName !== "main") return `its base is ${baseRefName}, not main`;
    const how = ["-X", "PUT", "-f", "merge_method=merge", "-f", `sha=${car.sha}`];
    if (!stack) {
      api(`pulls/${car.number}/merge`, ...how);
      return undefined;
    }
    // GitHub merges what is open below it in the stack along with it
    const below = stack.entries.nodes.find(
      (entry) =>
        entry.position < (stackEntry?.position ?? Number.POSITIVE_INFINITY) &&
        entry.pullRequest.number !== car.number &&
        entry.pullRequest.state === "OPEN",
    );
    if (below)
      return `#${below.pullRequest.number} below it in its stack is still open and would be merged with it`;
    interface Merge {
      status: "pending" | "merged" | "enqueued" | "failed";
      details: { message?: string; uuid?: string };
    }
    const path = `pulls/${car.number}/merge-async`;
    let merge = api<Merge>(path, ...how, "-f", "merge_action=direct_merge");
    const { uuid } = merge.details;
    for (let look = 0; merge.status === "pending" && look < 30; look++) {
      run("sleep", ["2"]);
      merge = api<Merge>(`${path}/${uuid}`);
    }
    if (merge.status === "merged") return undefined;
    return `GitHub didn't merge it: "${merge.details.message ?? merge.status}"`;
  } catch (error) {
    return `GitHub didn't merge it: "${refusal(error)}"`;
  }
}

function arrive(name: string, head: string, main: string, cars: Car[], tests: string[]): void {
  // Main becomes the very commit that was tested. If somebody merged by hand in the meantime, the
  // pull requests are merged one by one: each has passed the required checks itself.
  const merges = git("rev-list", "--first-parent", "--reverse", `${main}..${head}`).split("\n");
  const pushed = pushMerges(merges, main);
  const exact = pushed === merges.length;
  const refused = new Map<Car, string>();
  for (const car of cars.slice(pushed)) {
    const without = [...refused.keys()].find((other) =>
      succeeds(() => git("merge-base", "--is-ancestor", other.sha, car.sha)),
    );
    if (without) {
      refused.set(car, `it contains the commits of #${without.number}, which wasn't merged`);
      continue;
    }
    if (!mergeOnGitHub(car)) continue;
    // right after another merge GitHub may still be busy with main
    run("sleep", ["5"]);
    const why = mergeOnGitHub(car);
    if (why) refused.set(car, why);
  }
  // A push with the workflow's token starts no workflow: main's images, caches and numbers, and
  // the UI tests if this isn't what the train has tested.
  for (const test of exact ? ["ci.yml"] : tests) startTest(test, "main");
  for (const car of cars) {
    const why = refused.get(car);
    if (why) takeOff(car, why);
    else setStatus(car, "success", `merged with ${name}`);
  }
  const list = cars.filter((car) => !refused.has(car)).map((car) => `#${car.number}`);
  say(`${name} has arrived: ${list.join(", ")}${exact ? "" : " (one by one)"}`);
}

if (import.meta.main) {
  git("fetch", "--quiet", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*");
  const trains = git(
    "for-each-ref",
    "--format=%(refname:lstrip=3) %(objectname)",
    "refs/remotes/origin/train/",
  )
    .split("\n")
    .filter(Boolean);
  let free = true;
  for (const train of trains) {
    const [name = "", head = ""] = train.split(" ");
    if (!follow(name, head, git("rev-parse", "origin/main"))) free = false;
  }
  const { workflow_runs } = api<{ workflow_runs: Run[] }>(
    "actions/workflows/ci.yml/runs?branch=main&status=completed&per_page=20",
  );
  // (a pull request from the branch `main` of a fork is listed here too)
  const last = workflow_runs.find(
    (run) => run.event !== "pull_request" && run.conclusion !== "cancelled",
  );
  if (last?.conclusion === "failure") {
    say("Main is red: no train departs before its fix is merged by hand.");
  } else if (free) {
    git("fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main");
    depart(git("rev-parse", "origin/main"));
  }
}
