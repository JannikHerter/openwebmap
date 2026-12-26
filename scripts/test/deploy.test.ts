// scripts/deploy.sh against a repository of its own, a stub `docker` (first on PATH) that keeps the
// stack in files, and a local HTTP server as the gateway that wait-stack.sh asks. What Docker and
// Compose really do in a switch, a cut and on the way back: scripts/test/deploy-trial.sh.
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it, type TestContext } from "vitest";

const REPO = resolve(import.meta.dirname, "../..");
const IMAGES = "ghcr.example/owner/openwebmap";
const OURS = ["geocoder", "traffic", "places", "transit", "valhalla", "gateway"];

/** The stub docker. In $STUB_DIR: running (service, version and fingerprint per line), images and
 * registry (image names), calls, no-start (a version that doesn't start: its containers are only
 * created). The compose files are lists of services; a container's
 * fingerprint is the settings file's checksum. */
const DOCKER = `#!/usr/bin/env bash
T="${"$"}{STUB_DIR:?}"
printf '%s\\n' "$*" >>"$T/calls"
args="$*"
case $1 in
  ps)
    s=$(sed -n 's/.*compose.service=\\([a-z]*\\).*/\\1/p' <<<"$args")
    while read -r svc rev hash; do
      [[ -z $s || $s == "$svc" ]] || continue
      case $args in
        *'{{.Names}}'*) printf '%s\\tx-%s-1\\trunning\\tUp 1 minute\\n' "$svc" "$svc" ;;
        *config_files*) echo "@BOX@/infra/docker-compose.yml,@BOX@/infra/compose.images.yml" ;;
        *config-hash*) echo "$svc $hash" ;;
        *image.revision*) printf '%s\\t%s\\n' "$svc" "$rev" ;;
        *'{{.ID}}'*) echo "id-$svc" ;;
        *) echo "$svc" ;;
      esac
    done < <(cat "$T/running"; [[ $args != *" -a "* ]] || cat "$T/created" 2>/dev/null) ;;
  inspect) for i; do [[ $i != id-* ]] || echo "$i 0"; done ;;
  image) grep -qxF "\${@: -1}" "$T/images" ;;
  manifest) grep -qxF "$3" "$T/registry" || { echo "manifest unknown" >&2; exit 1; } ;;
  pull) echo "$3" >>"$T/images" ;;
  run) [[ ! -e $T/index-bad ]] || { echo "error: index version 9 (expected 3)"; exit 1; }
       echo '{"features":[{"type":"Feature"}]}' ;;
  compose)
    env=$(sed 's/.*--env-file \\([^ ]*\\) .*/\\1/' <<<"$args")
    file=$(sed 's/.*--env-file [^ ]* -f \\([^ ]*\\) .*/\\1/' <<<"$args")
    v=$(sed -n 's/^OWM_VERSION=//p' "$env")
    hash=$(cat "$env" "$file" | cksum | cut -d' ' -f1)
    case $args in
      *"config --hash"*) while read -r s; do echo "$s $hash"; done <"$file" ;;
      *"config --services") cat "$file" ;;
      *"config --profiles") ;;
      *"config --images"*) while read -r s; do echo "@IMAGES@/$s:$v"; done <"$file" ;;
      *" up "*) while read -r s; do echo "$s $v $hash"; done <"$file" >"$T/running.new"
                rm -f "$T/created"
                if [[ $v == "$(cat "$T/no-start" 2>/dev/null)" ]]; then
                  mv "$T/running.new" "$T/created"; : >"$T/running"; exit 1
                fi
                mv "$T/running.new" "$T/running" ;;
    esac ;;
esac
`;

/** A server's checkout at commit A, whose services run, next to the repository it comes from. */
async function box({ onTestFinished }: TestContext) {
  const tmp = mkdtempSync(join(tmpdir(), "owm-deploy-"));
  const [dev, home, stub] = [join(tmp, "dev"), join(tmp, "box"), join(tmp, "stub")];
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  const write = (path: string, body: string) => {
    mkdirSync(resolve(path, ".."), { recursive: true });
    writeFileSync(path, body);
  };
  const read = (path: string) => readFileSync(join(tmp, path), "utf8");

  git(tmp, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(tmp, "init", "-q", "-b", "main", "dev");
  git(dev, "remote", "add", "origin", join(tmp, "origin.git"));
  for (const f of ["deploy.sh", "dev/lib", "dev/wait-stack.sh"])
    cpSync(join(REPO, "scripts", f), join(dev, "scripts", f), { recursive: true });
  write(join(dev, "infra/docker-compose.yml"), "gateway\ngeocoder\nplaces\n");
  write(join(dev, "infra/compose.images.yml"), "");
  write(join(dev, ".gitignore"), "/data/\n/infra/.env\n");
  write(join(dev, "docs/server-updates.md"), "# Steps\n");
  write(join(stub, "registry"), "");
  write(join(stub, "images"), "");

  /** A commit on main, with images from CI or without. */
  const commit = (files: Record<string, string> = {}, images = true) => {
    for (const [path, body] of Object.entries(files)) write(join(dev, path), body);
    git(dev, "add", "-A");
    git(dev, "commit", "-q", "--allow-empty", "-m", "a merge");
    git(dev, "push", "-q", "origin", "HEAD:main");
    const id = git(dev, "rev-parse", "HEAD");
    if (images)
      writeFileSync(join(stub, "registry"), OURS.map((s) => `${IMAGES}/${s}:${id}\n`).join(""), {
        flag: "a",
      });
    return id;
  };
  const a = commit();
  git(tmp, "clone", "-q", "origin.git", "box");
  for (const f of [
    "valhalla/valhalla_tiles.tar",
    "valhalla/traffic.tar",
    "tiles/basemap.pmtiles",
    "geocoder/index/meta.json",
    "transit/live/x",
  ])
    write(join(home, "data", f), "x");
  write(join(home, "infra/.env"), `OWM_IMAGES=${IMAGES}\nOWM_VERSION=${a}\n`);
  write(join(stub, "docker"), DOCKER.replaceAll("@BOX@", home).replaceAll("@IMAGES@", IMAGES));
  chmodSync(join(stub, "docker"), 0o755);

  /** Versions whose places service doesn't answer. */
  const broken = new Set<string>();
  const server = createServer((_, res) => {
    const version = read("stub/running").split(" ")[1] ?? "";
    const ok = !broken.has(version);
    res.writeHead(ok ? 200 : 502).end(ok ? '"ok":true "features":[{' : "");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));

  const env = {
    ...process.env,
    PATH: `${stub}:${process.env.PATH}`,
    STUB_DIR: stub,
    OWM_COMPOSE_PROJECT: "x",
    OWM_GATEWAY_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    OWM_DEPLOY_WAIT: "2",
    OWM_DEPLOY_SOAK: "0",
    OWM_DEPLOY_LOCK_WAIT: "1",
  };
  const deploy = (...args: string[]) =>
    new Promise<{ code: number; out: string }>((done) => {
      execFile(
        join(home, "scripts/deploy.sh"),
        args,
        { cwd: home, env, timeout: 50_000 },
        (error, stdout, stderr) =>
          done({
            code: error ? (typeof error.code === "number" ? error.code : -1) : 0,
            out: stdout + stderr,
          }),
      );
    });
  // the services as `docker compose up` by hand starts them
  execFileSync(
    join(stub, "docker"),
    `compose --env-file ${home}/infra/.env -f ${home}/infra/docker-compose.yml up -d`.split(" "),
    { env },
  );
  onTestFinished(() => {
    server.close();
    rmSync(tmp, { recursive: true, force: true });
  });
  return {
    a,
    home,
    commit,
    broken,
    deploy,
    read,
    write: (path: string, body: string) => write(join(tmp, path), body),
    exists: (path: string) => existsSync(join(tmp, path)),
    /** All that a deploy changes. */
    state: () =>
      [read("stub/running"), read("box/infra/.env"), git(home, "rev-parse", "HEAD")].join("\n"),
    head: () => git(home, "rev-parse", "HEAD"),
  };
}

const before = (text: string) => `# Steps\n\n- **2026-12-24, before the deploy:** ${text}\n`;

// (they wait more than they compute)
describe.concurrent("deploy.sh", () => {
  it("takes the newest commit that has images, and goes back to the one before", async (t) => {
    const { expect } = t;
    const b = await box(t);
    const good = b.commit();
    const bare = b.commit({}, false);
    const r = await b.deploy();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("main is 1 commits further");
    expect(r.out).toContain("DEPLOYED");
    expect(b.head()).toBe(good);
    expect(b.read("stub/running")).toMatch(new RegExp(`^gateway ${good} `));
    expect(b.read("stub/calls")).toContain(`pull -q ${IMAGES}/places:${good}`);
    expect(b.read("stub/calls")).not.toContain(`pull -q ${IMAGES}/places:${bare}`);
    expect(b.read("box/data/.deploy/before/version").trim()).toBe(b.a);

    const again = await b.deploy();
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain("nothing to do");

    // a deploy of the same version, for a setting, isn't what `back` takes back
    const env = `NEW=1\n${b.read("box/infra/.env")}`;
    b.write("box/infra/.env", env);
    const setting = await b.deploy();
    expect(setting.code, setting.out).toBe(0);
    expect(setting.out).toContain("DEPLOYED");

    const back = await b.deploy("back");
    expect(back.code, back.out).toBe(0);
    expect(b.head()).toBe(b.a);
    expect(b.read("box/infra/.env")).toBe(env.replace(good, b.a));
  });

  it("goes back by itself when the new version doesn't answer", async (t) => {
    const { expect } = t;
    const b = await box(t);
    const was = b.state();
    b.broken.add(b.commit({ "infra/docker-compose.yml": "gateway\nplaces\n" }));
    const r = await b.deploy();
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain("WENT BACK");
    expect(b.state()).toBe(was);
    expect(b.exists("box/data/.deploy/switching")).toBe(false);
  });

  it("says loudly when going back fails, tries that first the next time, or gives up", async (t) => {
    const { expect } = t;
    const b = await box(t);
    const was = b.state();
    const bad = b.commit();
    b.broken.add(bad);
    b.write("stub/no-start", b.a);
    const r = await b.deploy();
    expect(r.code, r.out).toBe(4);
    expect(r.out).toContain("THE DEPLOY FAILED, AND SO DID GOING BACK");
    b.write("stub/no-start", "");
    const check = await b.deploy("check");
    expect(check.code, check.out).toBe(2);
    const next = await b.deploy();
    expect(next.code, next.out).toBe(2);
    expect(next.out).toContain("WENT BACK");
    expect(b.state()).toBe(was);

    // the version before is beyond repair: a newer one can still be deployed
    b.write("stub/no-start", b.a);
    expect((await b.deploy()).code).toBe(4);
    const good = b.commit();
    const given = await b.deploy("--anyway");
    expect(given.code, given.out).toBe(2);
    expect(given.out).toContain("GAVE UP");
    const repair = await b.deploy("--anyway");
    expect(repair.code, repair.out).toBe(0);
    expect(b.read("stub/running")).toMatch(new RegExp(`^gateway ${good} .*\ngeocoder .*\nplaces `));
    expect(b.exists("box/data/.deploy/given-up")).toBe(false);
    expect(b.head()).toBe(good);
  });

  it("changes nothing when data is missing, and says what to run", async (t) => {
    const { expect } = t;
    const b = await box(t);
    const was = b.state();
    b.commit();
    b.write("stub/index-bad", "");
    const r = await b.deploy();
    expect(r.code, r.out).toBe(3);
    expect(r.out).toContain("index version 9 (expected 3)) → scripts/data/import-geocoder.sh");
    expect(b.state()).toBe(was);
  });

  it("stops for a step that has to come first, until it is done", async (t) => {
    const { expect } = t;
    const b = await box(t);
    const was = b.state();
    b.commit({ "docs/server-updates.md": before("remove `X`\n  from `infra/.env`.") });
    const r = await b.deploy();
    expect(r.code, r.out).toBe(3);
    expect(r.out).toContain("before the deploy:** remove `X` from `infra/.env`.");
    expect(b.state()).toBe(was);
    const check = await b.deploy("check");
    expect(check.code, check.out).toBe(0);
    expect(b.state()).toBe(was);
    const done = await b.deploy("--steps-done");
    expect(done.code, done.out).toBe(0);
    // known now
    b.commit();
    const next = await b.deploy();
    expect(next.code, next.out).toBe(0);
    expect(next.out).not.toContain("remove `X`");
  });

  it("refuses what it couldn't take back", async (t) => {
    const { expect } = t;
    const b = await box(t);
    b.commit();
    b.write("box/infra/docker-compose.yml", "gateway\n");
    const dirty = await b.deploy();
    expect(dirty.code).toBe(2);
    expect(dirty.out).toContain("the checkout has changes");
    b.write("box/infra/docker-compose.yml", "gateway\ngeocoder\nplaces\n");

    // a setting that no container has yet, and nobody knows what they had before
    b.write("box/infra/.env", `OWM_IMAGES=${IMAGES}\nOWM_VERSION=${b.a}\nNEW=1\n`);
    const was = b.state();
    const r = await b.deploy();
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain("going back couldn't restore");
    expect(b.state()).toBe(was);
  });

  it("changes nothing next to another deploy, a data script or a data swap", async (t) => {
    const { expect } = t;
    const b = await box(t);
    b.commit();
    const was = b.state();
    const held = async (command: string[], ready: () => void, code: number, says: string) => {
      const child = execFile(command[0] ?? "", command.slice(1), { cwd: b.home });
      try {
        await expect.poll(ready, { timeout: 30_000 }).toBeUndefined();
        const r = await b.deploy();
        expect(r.code, r.out).toBe(code);
        expect(r.out).toContain(says);
        expect(b.state()).toBe(was);
      } finally {
        child.stdin?.end();
      }
    };
    const locked = (file: string) => {
      mkdirSync(join(b.home, "data/.deploy"), { recursive: true });
      const path = join(b.home, "data", file);
      return [
        ["flock", path, "cat"],
        () => {
          let free = true;
          try {
            execFileSync("flock", ["-n", path, "true"]);
          } catch {
            free = false;
          }
          if (free) throw new Error("not locked yet");
        },
      ] as const;
    };
    await held([...locked(".deploy/lock")[0]], locked(".deploy/lock")[1], 75, "another deploy");
    await held([...locked("transit/.lock")[0]], locked("transit/.lock")[1], 75, "a data swap");
    b.write("box/scripts/data/x.sh", "touch data/up; cat\n");
    const up = () => {
      if (!b.exists("box/data/up")) throw new Error("not started yet");
    };
    await held(["bash", "scripts/data/x.sh"], up, 2, "a data script runs");
  });
});

it("the steps in docs/server-updates.md are in the form that deploy.sh reads", ({ expect }) => {
  const page = readFileSync(join(REPO, "docs/server-updates.md"), "utf8");
  const list = page.slice(page.indexOf("## You must do"), page.indexOf("### Adding a step"));
  const steps = list.split("\n").filter((line) => line.startsWith("- "));
  expect(steps.length).toBeGreaterThan(0);
  for (const step of steps)
    expect(step).toMatch(/^- \*\*\d{4}-\d\d-\d\d, (before|after) the deploy:\*\* \S/);
  const dates = steps.map((step) => step.slice(4, 14));
  expect(dates).toEqual(dates.toSorted().toReversed());
});
