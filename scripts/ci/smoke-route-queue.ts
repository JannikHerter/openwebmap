#!/usr/bin/env node
/**
 * Checks the gateway's queue for long bike and walking searches that nobody is waiting for
 * (`X-Owm-Lane: background`, infra/caddy/Caddyfile) with the real Caddyfile in front of a
 * stand-in for Valhalla that answers when told to: only two reach the router at once, everybody
 * else's route passes them, and one whose client hangs up or stops reading makes room for the
 * next.
 *
 *   node scripts/ci/smoke-route-queue.ts [<Caddy image>]   (smoke-gateway.sh runs it)
 */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { fileURLToPath } from "node:url";

const IMAGE = process.argv[2] ?? "caddy:2.11";
const CADDYFILE = fileURLToPath(new URL("../../infra/caddy/Caddyfile", import.meta.url));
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
    ],
    ...["-v", `${CADDYFILE}:/etc/caddy/Caddyfile:ro`, IMAGE],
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
  const ask = (id: string, background: boolean, signal?: AbortSignal) =>
    fetch(`${gateway}/api/route/route`, {
      method: "POST",
      headers: background ? { "x-owm-lane": "background" } : {},
      body: JSON.stringify({ id }),
      signal: signal ?? null,
    }).then(
      (r) => r.status,
      () => 0,
    );
  const longOnes = () => arrived.filter((id) => id.startsWith("long"));

  const hangUp = new Map([1, 2, 3, 4, 5, 6].map((n) => [n, new AbortController()]));
  const answers = [...hangUp].map(([n, { signal }]) => ask(`long${n}`, true, signal));
  await until("two long searches", () => open.size === 2);
  check("somebody else's route doesn't wait", (await ask("car", false)) === 200);
  // an unmarked bike route is one somebody is looking at
  const own = ask("long-own", false);
  await until("the route of somebody who waits", () => open.has("long-own"));
  open.get("long-own")?.end("{}");
  check("nor does a long route somebody asked for", (await own) === 200);
  check("two long searches run at once", longOnes().length === 3);

  // two answered: the next two, and never more than two (and the one above)
  for (const id of longOnes().slice(0, 2)) open.get(id)?.end("{}");
  await until("the next two", () => longOnes().length === 5 && open.size === 2);
  check("the next ones follow, two at a time", most <= 3);

  // the two running and one that waits hang up: the last one gets its turn
  const waiting = [1, 2, 3, 4, 5, 6].filter((n) => !arrived.includes(`long${n}`));
  const last = waiting[1];
  for (const n of hangUp.keys()) {
    if (open.has(`long${n}`) || n === waiting[0]) hangUp.get(n)?.abort();
  }
  await until("the last one", () => open.has(`long${last}`));
  open.get(`long${last}`)?.end("{}");
  const codes = await Promise.all(answers);
  check(
    "those that hang up make room for the last one",
    codes.filter((c) => c === 200).length === 3 && codes.filter((c) => c === 0).length === 3,
  );

  // two phones in a tunnel: one lost its connection before all of its question was sent, the
  // other while its answer came (straight to the container: Docker's proxy would read it)
  const host = docker(
    "inspect",
    "-f",
    "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
    NAME,
  );
  const phone = (sent: string, length: number) => {
    const socket = connect(8080, host).pause();
    socket.on("error", () => {});
    socket.write(
      `POST /api/route/route HTTP/1.1\r\nHost: gateway\r\nX-Owm-Lane: background\r\nContent-Length: ${length}\r\n\r\n${sent}`,
    );
    return socket;
  };
  const question = JSON.stringify({ id: "long-unread" });
  const phones = [phone(question.slice(0, 5), question.length), phone(question, question.length)];
  await until("the second phone's search", () => open.has("long-unread"));
  open.get("long-unread")?.end(JSON.stringify({ trip: "x".repeat(2_000_000) }));
  const after = ["long7", "long8"].map((id) => ask(id, true));
  await until("two more searches", () => open.has("long7") && open.has("long8"));
  for (const id of ["long7", "long8"]) open.get(id)?.end("{}");
  check(
    "so do phones that lose their connection halfway",
    (await Promise.all(after)).every((c) => c === 200),
  );
  for (const socket of phones) socket.destroy();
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
  router.closeAllConnections();
  router.close();
}
process.exitCode = failed.length ? 1 : 0;
