#!/usr/bin/env bash
# Serves the built web app through the real Caddyfile and checks that the page and every
# bundle file are reachable (catches route collisions like /assets vs. map assets).
# Usage: pnpm --filter @openwebmap/web build && scripts/ci/smoke-gateway.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIST="$ROOT/apps/web/dist"
[[ -f "$DIST/index.html" ]] || { echo "build the web app first" >&2; exit 1; }
EMPTY="$(mktemp -d)"
NAME="owm-gateway-smoke-$$"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$EMPTY"' EXIT

docker run -d --name "$NAME" -p 127.0.0.1:18080:8080 \
  -e TRAFFIC_UPSTREAM=127.0.0.1:1 \
  -v "$ROOT/infra/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" \
  -v "$DIST:/srv/web:ro" -v "$EMPTY:/srv/tiles:ro" -v "$EMPTY:/srv/map-assets:ro" \
  caddy:2.10 >/dev/null

for _ in $(seq 1 30); do curl -sf -o /dev/null http://127.0.0.1:18080/ && break; sleep 0.5; done

fail=0
check() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18080$1")"
  if [[ "$code" != "200" ]]; then echo "FAIL $1 -> $code"; fail=1; else echo "ok   $1"; fi
}
check /
check /manifest.webmanifest
for f in icon.svg icon-192.png icon-512.png icon-maskable-512.png apple-touch-icon.png; do check "/$f"; done
for f in "$DIST"/assets/*; do check "/assets/$(basename "$f")"; done
# the SPA fallback must not swallow API misses
code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18080/api/nope)"
[[ "$code" == "404" ]] && echo "ok   /api/nope -> 404" || { echo "FAIL /api/nope -> $code"; fail=1; }
exit $fail
