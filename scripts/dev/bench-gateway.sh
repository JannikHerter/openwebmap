#!/usr/bin/env bash
# Serves a build of the web app the way production does, for `pnpm --filter @openwebmap/web
# bench`: the production Caddyfile (HTTP/2 over TLS, Brotli, cache headers, the service
# worker) in a container of its own, on the Docker stack's network, with this checkout's
# apps/web/dist and the shared data/tiles. The stack's gateway on :8080 serves the main
# checkout's build over plain HTTP/1.1, where the browser opens at most six connections:
# tile loading there says little about the real site.
#
#   scripts/dev/bench-gateway.sh start [--dist <folder>] [--port N]   prints the URL
#   scripts/dev/bench-gateway.sh stop [--port N]
#
# --dist: another build to serve (e.g. one of the main branch, for a before/after comparison);
# default apps/web/dist (`pnpm --filter @openwebmap/web build` first). The port is this
# checkout's dev server port + 2000 (apps/web/dev-server.ts), so worktrees don't collide;
# --port: another one, for a second build next to the first (bench them in turns).
# OWM_TILES=<folder>: its .pmtiles files are served at /tiles/<file> in place of data/tiles'
# (tiles built in a worktree, as the dev server's OWM_TILES): both through hard links in
# .bench/tiles-<port>, data/tiles itself stays as it is.
# The certificate is Caddy's own (`tls internal`): the bench script accepts it, a browser asks.
# Needs the stack (`pnpm infra:up`). Nothing survives a reboot: run `start` again.
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD

cmd=${1:-}
shift || true
dist="$root/apps/web/dist"
port=""
while (($#)); do
  case $1 in
    --dist) dist=$(realpath "$2") && shift ;;
    --port) port=$2 && shift ;;
    *) echo "unknown option $1" >&2 && exit 64 ;;
  esac
  shift
done

dev_port=$(node -e 'import("./apps/web/dev-server.ts").then((m) => console.log(m.devPort))')
port=${port:-$((dev_port + 2000))}
name="owm-bench-gateway-$port"

case $cmd in
  start)
    [[ -f $dist/index.html ]] || { echo "no build in $dist" >&2 && exit 1; }
    network=$(docker inspect openwebmap-gateway-1 --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' 2>/dev/null) ||
      { echo "the stack's gateway isn't running (pnpm infra:up)" >&2 && exit 1; }
    # the same upstreams as the stack's gateway
    mapfile -t envs < <(docker inspect openwebmap-gateway-1 --format '{{range .Config.Env}}{{println .}}{{end}}' |
      grep -E '^(ASK|PLACES|TRAFFIC|TRANSIT|TRANSIT_PLAN)_UPSTREAM=')
    tiles=$(realpath data/tiles)
    if [[ -n ${OWM_TILES:-} ]]; then
      farm="$root/.bench/tiles-$port"
      rm -rf "$farm" && mkdir -p "$farm"
      for f in "$tiles"/* "$OWM_TILES"/*.pmtiles; do
        [[ -f $f ]] && ln -f "$(realpath "$f")" "$farm/"
      done
      tiles=$farm
    fi
    docker rm -f "$name" >/dev/null 2>&1 || true
    docker run -d --rm --name "$name" --network "$network" \
      -p "127.0.0.1:$port:$port" \
      -e "OWM_SITE=https://localhost:$port" \
      "${envs[@]/#/-e}" \
      -v "$root/infra/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" \
      -v "$dist:/srv/web:ro" \
      -v "$tiles:/srv/tiles:ro" \
      -v "$(realpath data/assets):/srv/map-assets:ro" \
      caddy:2.11 >/dev/null
    scripts/dev/wait-http.sh "https://localhost:$port/" --insecure --timeout 30 >/dev/null
    echo "https://localhost:$port"
    ;;
  stop)
    docker rm -f "$name" >/dev/null 2>&1 || true
    ;;
  *)
    echo "usage: bench-gateway.sh start [--dist <folder>] [--port N] | stop [--port N]" >&2
    exit 64
    ;;
esac
