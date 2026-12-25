#!/usr/bin/env bash
# Measure Caddy's memory for 36 overlapping JSON responses (two web e2e runs, three
# browsers each, six HTTP/1.1 connections per browser). No tile reads or shared services.
# Linux with cgroup v2. Compare the stack's Go memory target with Caddy's default (0.9).
# GC timing and the number of cores affect the peak. The limit is a soft target.
#
#   scripts/dev/heavy-lock.sh -- scripts/bench/gateway-compression.sh [0.9]
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
route="$root/apps/android/app/src/test/resources/fixtures/route/koeln-duesseldorf-alternatives.json"
read -r image memory swap debug ratio < <(
  docker compose --env-file /dev/null -f "$root/infra/docker-compose.yml" \
    -f "$root/infra/compose.16gb.yml" config --format json gateway | node -e '
      const g = JSON.parse(require("node:fs").readFileSync(0)).services.gateway;
      console.log(g.image, g.mem_limit, g.memswap_limit, g.environment.GODEBUG, g.environment.AUTOMEMLIMIT);'
)
ratio="${1:-$ratio}"
echo "$image, $memory bytes, AUTOMEMLIMIT=$ratio"

# The fixture server and clients share only the gateway's loopback network.
# Their allocations stay out of the gateway's memory.stat.
gateway=$(docker run -d --network none --add-host valhalla:127.0.0.1 \
  -e TRAFFIC_UPSTREAM=127.0.0.1:8090 -e "GODEBUG=$debug" -e "AUTOMEMLIMIT=$ratio" \
  --memory "$memory" --memory-swap "$swap" -v "$root/infra/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" "$image")
trap 'docker rm -fv "$gateway" >/dev/null' EXIT
(
  source "$root/scripts/dev/lib/wait.sh"
  WAIT_TIMEOUT=20
  check() {
    timeout "$(probe_time 5)" docker exec "$gateway" wget -q -O /dev/null \
      http://127.0.0.1:8080/.well-known/assetlinks.json || return 1
  }
  wait_until "the isolated gateway"
)
pid=$(docker inspect -f '{{.State.Pid}}' "$gateway")
group=$(sed -n 's/^0:://p' "/proc/$pid/cgroup")
stat="/sys/fs/cgroup${group:?requires cgroup v2}/memory.stat"
[[ -f "$stat" ]] || { echo "cannot read $stat" >&2; exit 1; }

docker run --rm -i --network "container:$gateway" -v "$stat:/memory.stat:ro" \
  -v "$route:/route.json:ro" node:24-bookworm-slim node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, request as ask } from "node:http";
import { zstdDecompressSync } from "node:zlib";

const route = readFileSync("/route.json");
const clients = 2 * 3 * 6;
const rounds = 10;
const pending = [];
// Keep the first chunk of every response in flight together. Otherwise a single
// encoder can serve many short responses in succession, especially on loopback.
const server = createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "application/json", "Content-Length": route.length });
  res.write(route.subarray(0, -1));
  pending.push(res);
  if (pending.length === clients) {
    setTimeout(() => {
      for (const response of pending.splice(0)) response.end(route.subarray(-1));
    }, 100);
  }
});
server.listen(8002, "127.0.0.1");
await once(server, "listening");

async function request() {
  const req = ask("http://127.0.0.1:8080/api/route/route", {
    method: "POST",
    headers: { "Accept-Encoding": "gzip, deflate, br, zstd" },
    signal: AbortSignal.timeout(5000),
  }).end("{}");
  const [res] = await once(req, "response");
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["content-encoding"], "zstd");
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  assert(zstdDecompressSync(bytes).equals(route));
  return bytes.length;
}

let peak = 0;
const sample = setInterval(() => {
  const anon = readFileSync("/memory.stat", "utf8").match(/^anon (\d+)$/m);
  peak = Math.max(peak, Number(anon[1]));
}, 10);
let bytes = 0;
for (let i = 0; i < rounds; i++) {
  for (const size of await Promise.all(Array.from({ length: clients }, request))) bytes += size;
}
clearInterval(sample);
server.close();
console.log(`${rounds * clients} routes, ${bytes} bytes of zstd, peak anon ${(peak / 2 ** 20).toFixed(1)} MiB`);
JS
