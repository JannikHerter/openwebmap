#!/usr/bin/env node
/**
 * Checks the gateway's queue for long bike and walking searches that nobody is waiting for
 * (`X-Owm-Lane: background`, infra/caddy/Caddyfile) with the real Caddyfile in front of a
 * stand-in for Valhalla that answers when told to: only so many (two here) reach the router at
 * once, those over 100 km (`background-far`) leave a place to the shorter ones, everybody
 * else's route passes them, one whose client hangs up or stops reading makes room for the next,
 * and only so many may wait.
 *
 *   node scripts/ci/smoke-route-queue.ts [<Caddy image>]   (smoke-gateway.sh runs it)
 */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const IMAGE = process.argv[2] ?? "caddy:2.11";
const CADDYFILE = readFileSync(new URL("../../infra/caddy/Caddyfile", import.meta.url), "utf8");
const NAME = `owm-route-queue-${process.pid}`;
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();

/** What reached the stand-in, in order, and the requests it hasn't answered. */
const arrived: string[] = [];
const open = new Map<string, ServerResponse>();
let most = 0;
let changed = () => {};

const router = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { id } = JSON.parse(body) as { id: string };
  arrived.push(id);
  if (req.headers["x-owm-lane"]) failed.push(`${id}: the router got the gateway's header`);
  if (id.startsWith("long")) {
    open.set(id, res);
    most = Math.max(most, open.size);
    res.on("close", () => {
      open.delete(id);
      changed();
    });
  } else res.end("{}");
  changed();
});

/** Answers a search, once. */
function answer(id: string, body = "{}") {
  const res = open.get(id);
  open.delete(id);
  res?.end(body);
}

const failed: string[] = [];
function check(what: string, ok: boolean) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed.push(what);
}
/** Waits for something to happen at the router. The deadline is only for a gateway that is broken. */
async function until(what: string, holds: () => boolean) {
  const deadline = AbortSignal.timeout(60_000);
  while (!holds()) {
    await new Promise<void>((resolve, reject) => {
      changed = resolve;
      deadline.onabort = () => reject(new Error(`still waiting: ${what} (arrived: ${arrived})`));
    });
  }
}

// without the limit on a search: it would free a place that was never given back
const folder = mkdtempSync(join(tmpdir(), "owm-route-queue-"));
const config = join(folder, "Caddyfile");
check("a search may run for 45 s", CADDYFILE.split("response_header_timeout 45s").length === 3);
writeFileSync(config, CADDYFILE.replaceAll("response_header_timeout 45s", ""));

router.listen(0, "0.0.0.0");
await once(router, "listening");
try {
  const { port } = router.address() as AddressInfo;
  docker(
    ...["run", "-d", "--name", NAME, "-p", "127.0.0.1::8080"],
    ...["--add-host", "host.docker.internal:host-gateway"],
    // a small send buffer, so that a client that doesn't read is felt at once (below)
    ...["--sysctl", "net.ipv4.tcp_wmem=4096 16384 65536"],
    ...[
      "-e",
      `VALHALLA_UPSTREAM=host.docker.internal:${port}`,
      "-e",
      "TRAFFIC_UPSTREAM=127.0.0.1:1",
      "-e",
      "VALHALLA_BACKGROUND_SEARCHES=2",
      "-e",
      "VALHALLA_FAR_SEARCHES=1",
    ],
    ...["-v", `${config}:/etc/caddy/Caddyfile:ro`, IMAGE],
  );
  const gateway = `http://${docker("port", NAME, "8080/tcp").split("\n")[0]}`;
  for (let i = 0; i < 60; i++) {
    const up = await fetch(`${gateway}/.well-known/assetlinks.json`).then(
      (r) => r.ok,
      () => false,
    );
    if (up) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const ask = (id: string, lane?: string, signal?: AbortSignal) =>
    fetch(`${gateway}/api/route/route`, {
      method: "POST",
      headers: lane ? { "x-owm-lane": lane } : {},
      body: JSON.stringify({ id }),
      signal: signal ?? null,
    }).then(
      (r) => r.status,
      () => 0,
    );
  const longOnes = () => arrived.filter((id) => id.startsWith("long"));

  const hangUp = new Map([1, 2, 3, 4, 5, 6].map((n) => [n, new AbortController()]));
  const answers = [...hangUp].map(([n, { signal }]) => ask(`long${n}`, "background", signal));
  await until("two long searches", () => open.size === 2);
  check("somebody else's route doesn't wait", (await ask("car")) === 200);
  // an unmarked bike route is one somebody is looking at
  const own = ask("long-own");
  await until("the route of somebody who waits", () => open.has("long-own"));
  answer("long-own");
  check("nor does a long route somebody asked for", (await own) === 200);
  check("two long searches run at once", longOnes().length === 3);

  // two answered: the next two, and never more than two (and the one above)
  for (const id of longOnes().slice(0, 2)) answer(id);
  await until("the next two", () => longOnes().length === 5 && open.size === 2);
  check("the next ones follow, two at a time", most <= 3);

  // one of the two running and one that waits hang up: the last one gets the only free place
  const numbers = [...hangUp.keys()];
  const [running, other] = numbers.filter((n) => open.has(`long${n}`));
  const [waiting, last] = numbers.filter((n) => !arrived.includes(`long${n}`));
  for (const n of [waiting, running]) hangUp.get(n ?? 0)?.abort();
  await until("the last one", () => open.has(`long${last}`));
  for (const n of [other, last]) answer(`long${n}`);
  const codes = await Promise.all(answers);
  check(
    "those that hang up make room for the last one",
    codes.filter((c) => c === 200).length === 4 && codes.filter((c) => c === 0).length === 2,
  );

  // two far ones: the second waits, although a place is free, and a shorter one gets it
  const far = ["long-far1", "long-far2"].map((id) => ask(id, "background-far"));
  await until("a far search", () => open.size === 1);
  const shorter = ask("long-shorter", "background");
  await until("the shorter search", () => open.has("long-shorter"));
  check("far searches leave a place to a shorter one", open.size === 2);
  for (const id of [...open.keys()]) answer(id);
  await until("the second far search", () => open.size === 1);
  for (const id of [...open.keys()]) answer(id);
  check(
    "and all are answered",
    (await Promise.all([...far, shorter])).every((c) => c === 200),
  );

  // two phones in a tunnel: one lost its connection before all of its question was sent, the
  // other while its answer came (straight to the container: Docker's proxy would read it)
  const host = docker(
    "inspect",
    "-f",
    "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
    NAME,
  );
  for (const lane of ["background", "background-far"]) {
    const phone = (sent: string, length: number) => {
      const socket = connect(8080, host).pause();
      socket.on("error", () => {});
      socket.write(
        `POST /api/route/route HTTP/1.1\r\nHost: gateway\r\nX-Owm-Lane: ${lane}\r\nContent-Length: ${length}\r\n\r\n${sent}`,
      );
      return socket;
    };
    const unread = `long-unread-${lane}`;
    const question = JSON.stringify({ id: unread });
    const phones = [phone(question.slice(0, 5), question.length), phone(question, question.length)];
    await until("the second phone's search", () => open.has(unread));
    answer(unread, JSON.stringify({ trip: "x".repeat(2_000_000) }));
    const after = [1, 2].map((n) => ask(`long-after${n}-${lane}`, lane));
    // (one at a time if they are far)
    for (let left = 2; left > 0; ) {
      await until("the searches after it", () => open.size > 0);
      const ids = [...open.keys()];
      for (const id of ids) answer(id);
      left -= ids.length;
    }
    check(
      `so do phones that lose their connection halfway (${lane})`,
      (await Promise.all(after)).every((c) => c === 200),
    );
    for (const socket of phones) socket.destroy();
  }

  // more than the gateway's memory holds: the ones too many hear it at once. (Caddy looks at the
  // count before it raises it, so one or two more can get in.)
  for (const { lane, limit } of [
    { lane: "background", limit: 100 },
    { lane: undefined, limit: 400 },
  ]) {
    const codes: number[] = [];
    for (let i = 0; i < limit + 10; i++)
      ask(`long-many${i}-${lane}`, lane).then((code) => {
        codes.push(code);
        changed();
      });
    await until(`one refused (${lane})`, () => codes.length > 0);
    const early = codes.every((c) => c === 503); // nothing has been answered yet
    while (codes.length < limit + 10) {
      for (const id of [...open.keys()]) answer(id);
      await until("the others", () => open.size > 0 || codes.length === limit + 10);
    }
    const answered = codes.filter((c) => c === 200).length;
    const refused = codes.filter((c) => c === 503).length;
    check(
      `${limit} may wait (${lane ?? "somebody waits"}), the next get a 503 at once`,
      early && answered >= limit && answered + refused === limit + 10,
    );
  }
} catch (err) {
  failed.push(String(err));
  console.log(`FAIL ${err}`);
  console.log(execFileSync("docker", ["logs", "--tail", "20", NAME], { encoding: "utf8" }));
} finally {
  try {
    docker("rm", "-f", NAME);
  } catch {
    // it never started
  }
  rmSync(folder, { recursive: true });
  router.closeAllConnections();
  router.close();
}
process.exitCode = failed.length ? 1 : 0;
