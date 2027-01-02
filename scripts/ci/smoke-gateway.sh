#!/usr/bin/env bash
# Serves the built web app through the real Caddyfile and checks that the page and every
# bundle file are reachable (catches route collisions like /assets vs. map assets).
# Usage: pnpm --filter @openwebmap/web build && scripts/ci/smoke-gateway.sh
#        GATEWAY_IMAGE=<image> scripts/ci/smoke-gateway.sh   the gateway image with the app in
#                                                            it (infra/gateway/Dockerfile)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
EMPTY="$(mktemp -d)"
NAME="owm-gateway-smoke-$$"
trap 'docker rm -f "$NAME" "$NAME-tls" "$NAME-files" >/dev/null 2>&1 || true; rm -rf "$EMPTY"' EXIT
mkdir -p "$EMPTY/none" "$EMPTY/tiles/junctions" "$EMPTY/tiles/offline"
echo '{"regions":[]}' >"$EMPTY/tiles/offline/regions.json"
echo '{}' >"$EMPTY/tiles/junctions/cycling-10-104.json"
head -c 5000 /dev/urandom >"$EMPTY/tiles/basemap.pmtiles"
if [[ -n "${GATEWAY_IMAGE:-}" ]]; then
  # the image's own Caddyfile and app; its files are copied out to compare the answers with
  IMAGE="$GATEWAY_IMAGE"
  DIST="$EMPTY/web"
  docker create --name "$NAME-files" "$IMAGE" >/dev/null
  docker cp -q "$NAME-files:/srv/web" "$DIST"
  site=()
else
  IMAGE=caddy:2.11
  DIST="$ROOT/apps/web/dist"
  site=(-v "$ROOT/infra/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$DIST:/srv/web:ro")
fi
[[ -f "$DIST/index.html" ]] || { echo "build the web app first" >&2; exit 1; }
# any file with its Brotli copy will do for the zones
cp "$DIST/index.html" "$EMPTY/tiles/lez.geojson"
cp "$DIST/index.html.br" "$EMPTY/tiles/lez.geojson.br"

# On cold runners Docker Hub sometimes rejects the Caddy pull (429 or authentication
# required). Try the same Docker Official Image on ECR Public only if the pull fails,
# so a failed container start or smoke check still fails the job.
if [[ -z "${GATEWAY_IMAGE:-}" ]] && ! docker image inspect "$IMAGE" >/dev/null 2>&1 &&
  ! docker pull "$IMAGE"; then
  IMAGE="public.ecr.aws/docker/library/$IMAGE"
  echo "Docker Hub pull failed, trying $IMAGE" >&2
fi

# host ports from Docker (free ones): runs from other worktrees at the same time don't collide
docker run -d --name "$NAME" -p 127.0.0.1::8080 \
  -e TRAFFIC_UPSTREAM=127.0.0.1:1 "${site[@]}" \
  -v "$EMPTY/tiles:/srv/tiles:ro" -v "$EMPTY/none:/srv/map-assets:ro" \
  "$IMAGE" >/dev/null
host_port() { docker port "$1" "$2/tcp" | head -1 | sed 's/.*://'; } # container, its port
HTTP="127.0.0.1:$(host_port "$NAME" 8080)"

for _ in $(seq 1 30); do curl -sf -o /dev/null http://$HTTP/ && break; sleep 0.5; done

fail=0
check() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://$HTTP$1")"
  if [[ "$code" != "200" ]]; then echo "FAIL $1 -> $code"; fail=1; else echo "ok   $1"; fi
}
check /
check /manifest.webmanifest
# the imprint and privacy pages under their short names, never the app in their place
for f in impressum datenschutz legal-notice privacy {nl,fr,tr,ar}/{legal-notice,privacy}; do
  if curl -s "http://$HTTP/$f" | cmp -s - "$DIST/$f.html"; then echo "ok   /$f"; else echo "FAIL /$f is not $f.html"; fail=1; fi
done
# the translations too must show a change at once (the `@page` matcher's /*/privacy)
if curl -sI "http://$HTTP/nl/privacy" | grep -i "^cache-control: no-cache" >/dev/null; then
  echo "ok   /nl/privacy is not cached"
else
  echo "FAIL /nl/privacy may be cached"; fail=1
fi
check /legal.css
# on the page with the timetables' publishers (apps/transit/src/credits.ts)
if curl -s "http://$HTTP/cynap-logo.png" | cmp -s - "$DIST/cynap-logo.png"; then
  echo "ok   /cynap-logo.png"
else
  echo "FAIL /cynap-logo.png is not the logo"; fail=1
fi
# the licences of the libraries in the bundle (apps/web/third-party-licenses.ts), not the app
if curl -s "http://$HTTP/third-party-licenses.txt" | cmp -s - "$DIST/third-party-licenses.txt"; then
  echo "ok   /third-party-licenses.txt"
else
  echo "FAIL /third-party-licenses.txt is not the build's"; fail=1
fi
# where to report a security hole (apps/web/security-txt.ts); another /.well-known address is a 404
got="$(curl -s -o "$EMPTY/security.txt" -w '%{http_code} %{content_type}' "http://$HTTP/.well-known/security.txt")"
if [[ "$got" == "200 text/plain; charset=utf-8" ]] && cmp -s "$EMPTY/security.txt" "$DIST/.well-known/security.txt"; then
  echo "ok   /.well-known/security.txt"
else
  echo "FAIL /.well-known/security.txt -> $got, or not the build's"; fail=1
fi
code="$(curl -s -o /dev/null -w '%{http_code}' "http://$HTTP/.well-known/nope")"
[[ "$code" == "404" ]] && echo "ok   /.well-known/nope -> 404" || { echo "FAIL /.well-known/nope -> $code"; fail=1; }
# the embeddable map (embed.html) under /embed, the only page other sites may frame
# every spelling the gateway lets be framed serves embed.html, never the app (Caddy cleans
# /embed%2F. to /embed for its matchers, where try_files would find the app)
for p in /embed /embed.html '/embed%2F.' '/%65mbed'; do
  if curl -s --path-as-is "http://$HTTP$p" | cmp -s - "$DIST/embed.html"; then echo "ok   $p"; else echo "FAIL $p is not embed.html"; fail=1; fi
done
embed_headers="$(curl -s -o /dev/null -D - "http://$HTTP/embed" | tr -d '\r')"
if grep -qi "^content-security-policy:.*frame-ancestors \*" <<<"$embed_headers" &&
  ! grep -qi "^x-frame-options:" <<<"$embed_headers"; then
  echo "ok   /embed may be framed"
else
  echo "FAIL /embed can't be framed: $(grep -i 'frame' <<<"$embed_headers" | tr '\n' ' ')"; fail=1
fi
# the app can't be framed, also not under another spelling of /embed (the file lookup
# falls back to the app there)
for p in / /EMBED /Embed.html /embed/ '/embed%2F'; do
  app_headers="$(curl -s --path-as-is -o /dev/null -D - "http://$HTTP$p" | tr -d '\r')"
  if grep -qi "^content-security-policy:.*frame-ancestors 'none'" <<<"$app_headers" &&
    grep -qi "^x-frame-options: DENY" <<<"$app_headers" &&
    [[ "$(grep -ci '^content-security-policy:' <<<"$app_headers")" == 1 ]]; then
    echo "ok   $p can't be framed"
  else
    echo "FAIL $p can be framed: $(grep -i 'frame' <<<"$app_headers" | tr '\n' ' ')"; fail=1
  fi
done
for f in icon.svg icon-192.png icon-512.png icon-maskable-512.png apple-touch-icon.png; do check "/$f"; done
for f in "$DIST"/assets/*; do check "/assets/$(basename "$f")"; done
# the page's own scripts draw the start map (apps/web/first-plugin.ts). The browser runs only
# those whose hash the header names
policy="$(curl -s -o /dev/null -w '%header{content-security-policy}' "http://$HTTP/")"
if node -e '
  const [page, policy] = process.argv.slice(1);
  const html = require("fs").readFileSync(page, "utf8");
  const inline = [...html.matchAll(/<script>([^]*?)<\/script>/g)].map((found) => found[1]);
  const hash = (text) => require("crypto").createHash("sha256").update(text).digest("base64");
  process.exit(inline.length && inline.every((s) => policy.includes(`sha256-${hash(s)}`)) ? 0 : 1);
' "$DIST/index.html" "$policy"; then
  echo "ok   / runs its inline scripts"
else
  echo "FAIL / blocks its inline scripts: $policy"; fail=1
fi
# the map style's sprite, served from the app; a missing sheet is a 404, not the page
sprite="$(cd "$DIST" && echo map-sprites/*)"
for f in light dark light@2x dark@2x; do check "/$sprite/$f.json"; check "/$sprite/$f.png"; done
if curl -sI "http://$HTTP/$sprite/light.json" | grep -i "cache-control:.*immutable" >/dev/null; then
  echo "ok   /$sprite/light.json is immutable"
else
  echo "FAIL /$sprite/light.json is not cached as immutable"; fail=1
fi
code="$(curl -s -o /dev/null -w '%{http_code}' http://$HTTP/map-sprites/nope.json)"
[[ "$code" == "404" ]] && echo "ok   /map-sprites/nope.json -> 404" || { echo "FAIL /map-sprites/nope.json -> $code"; fail=1; }
# map data is cached for a day, but a junction cell that isn't there only for minutes: the
# next data build may add it
tile_cache() { # url path, expected status and Cache-Control
  local got
  got="$(curl -s -o /dev/null -w '%{http_code} %header{cache-control}' "http://$HTTP$1")"
  if [[ "$got" == "$2" ]]; then echo "ok   $1 -> $got"; else echo "FAIL $1 -> $got, not $2"; fail=1; fi
}
# a slice of an archive: the right bytes as a file of its own, whatever a browser's cache asks for
slice="/tiles/basemap.pmtiles?s=1000-2999&b=x"
tile_cache "$slice" "200 public, max-age=2592000, s-maxage=86400"
if curl -s -H 'Range: bytes=5-6' -H 'If-Range: "x"' "http://$HTTP$slice" |
  cmp -s - <(tail -c +1001 "$EMPTY/tiles/basemap.pmtiles" | head -c 2000); then
  echo "ok   $slice has its bytes"
else
  echo "FAIL $slice has other bytes"; fail=1
fi
named="$(curl -s -o /dev/null -w '%header{x-owm-slice} %header{content-range}' "http://$HTTP$slice")"
if [[ "$named" == "1000-2999 " ]]; then echo "ok   $slice names its bytes"; else
  echo "FAIL $slice names its bytes as '$named' (with a Content-Range Firefox doesn't cache it)"; fail=1
fi
tile_cache "/tiles/basemap.pmtiles?s=0-1,5-6&b=x" "200 public, max-age=86400"
# nothing hidden, such as a build that is still arriving
mkdir -p "$EMPTY/tiles/.next"
cp "$EMPTY/tiles/basemap.pmtiles" "$EMPTY/tiles/.next/basemap.pmtiles"
tile_cache "/tiles/.next/basemap.pmtiles?s=0-1&b=x" "404 public, max-age=86400"
tile_cache "/tiles/none.pmtiles?s=0-1&b=x" "404 public, max-age=86400"
# the engine's packs: whole, by range and as a slice, kept for good; what names them isn't
id=0123456789abcdef0123456789abcdef
pack="/data/packs/graph-$id.pack" engine="$EMPTY/tiles/.engine"
mkdir -p "$engine/packs" "$engine/europe"
cp "$EMPTY/tiles/basemap.pmtiles" "$engine/packs/graph-$id.pack"
cp "$EMPTY/tiles/basemap.pmtiles" "$engine/packs/graph-$id.pack.new"
echo '{}' | tee "$engine/current.json" >"$engine/europe/20261228-135157.json"
tile_cache /data/current.json "200 no-cache"
tile_cache /data/europe/20261228-135157.json "200 public, max-age=31536000, immutable"
tile_cache /data/europe/20261228-135158.json "404 no-store"
tile_cache "$pack" "200 public, max-age=31536000, immutable"
tile_cache "$pack?s=1000-2999" "200 public, max-age=31536000, immutable"
tile_cache "$pack.new" "404 "
tile_cache /data/.lock "404 "
tile_cache "/tiles/.engine/packs/graph-$id.pack" "404 public, max-age=86400"
for how in "$pack" "$pack?s=1000-2999"; do
  if curl -s --compressed -H 'Range: bytes=1000-2999' "http://$HTTP$how" |
    cmp -s - <(tail -c +1001 "$EMPTY/tiles/basemap.pmtiles" | head -c 2000); then
    echo "ok   $how has its bytes"
  else
    echo "FAIL $how has other bytes"; fail=1
  fi
done
tile_cache /tiles/junctions/cycling-10-104.json "200 public, max-age=86400"
tile_cache /tiles/junctions/cycling-10-105.json "404 public, max-age=300"
# the region the apps read at every start: a server with older tiles has none, no error
tile_cache /tiles/region.json "204 no-cache"
echo '{}' >"$EMPTY/tiles/region.json"
tile_cache /tiles/region.json "200 no-cache"
tile_cache /tiles/speed-signs.json "204 no-cache"
# the same for the layer with sun and shade: a server without it doesn't offer it
tile_cache /tiles/sky.json "204 no-cache"
# the regions' list is a file; with a region's layouts it comes from the places service (none here)
check /tiles/offline/regions.json
code="$(curl -s -o /dev/null -w '%{http_code}' "http://$HTTP/tiles/offline/regions.json?layout=belgie")"
if [[ "$code" == 50[23] ]]; then echo "ok   regions.json?layout= asks the places service"; else echo "FAIL regions.json?layout= -> $code, not 502 or 503"; fail=1; fi
# the build's Brotli copies go to browsers that take them, byte for byte the same file;
# others still get the file (compressed by the gateway or not)
brotli_check() { # url path, file
  local enc
  # "200 br": Caddy 2.10 answered 206 for these, which the service worker's cache refuses
  enc="$(curl -s -o /dev/null -D - -H 'Accept-Encoding: br' "http://$HTTP$1" |
    tr -d '\r' | awk 'NR == 1 { printf "%s ", $2 } tolower($1) == "content-encoding:" { print $2 }')"
  if [[ "$enc" == "200 br" ]] &&
    curl -s --compressed -H 'Accept-Encoding: br' "http://$HTTP$1" | cmp -s - "$2" &&
    curl -s --compressed -H 'Accept-Encoding: gzip' "http://$HTTP$1" | cmp -s - "$2" &&
    curl -s "http://$HTTP$1" | cmp -s - "$2"; then
    echo "ok   $1 (Brotli copy)"
  else
    echo "FAIL $1: Brotli copy not served, or not the same bytes (status and content-encoding: ${enc:-none})"
    fail=1
  fi
}
largest="$(find "$DIST/assets" -name '*.js' -printf '%s %f\n' | sort -n | tail -1 | cut -d' ' -f2)"
[[ -f "$DIST/assets/$largest.br" ]] || { echo "FAIL no Brotli copy of $largest in the build"; fail=1; }
brotli_check "/assets/$largest" "$DIST/assets/$largest"
brotli_check / "$DIST/index.html"
# the app's page only names MapLibre's files, the worker's first (apps/web/vite.config.ts,
# parallelDownloads): preloaded by the page, they hold up the search box on a slow line
maplibre="$(grep -oE '<link [^>]*/assets/maplibre-[^>]*>' "$DIST/index.html" || true)"
if [[ "$(head -1 <<<"$maplibre")" == *-worker-* ]] && ! grep -qv 'rel="owm-modulepreload"' <<<"$maplibre"; then
  echo "ok   the page leaves MapLibre's download to the app"
else
  echo "FAIL the page preloads MapLibre itself, or doesn't name its worker first"; fail=1
fi
brotli_check /tiles/lez.geojson "$EMPTY/tiles/lez.geojson"
tile_cache /tiles/lez.geojson "200 public, max-age=86400"
# zones from before the copy existed
rm "$EMPTY/tiles/lez.geojson.br"
if curl -s --compressed -H 'Accept-Encoding: br, gzip' "http://$HTTP/tiles/lez.geojson" |
  cmp -s - "$EMPTY/tiles/lez.geojson"; then
  echo "ok   /tiles/lez.geojson without a Brotli copy"
else
  echo "FAIL /tiles/lez.geojson without a Brotli copy"; fail=1
fi
# TLS mode (infra/compose.tls.yml): with a host name the same site answers on 443 over
# HTTP/2, port 80 redirects there and plain :8080 stays. "localhost" gets a certificate from
# Caddy's own CA (no ACME), hence -k.
docker run -d --name "$NAME-tls" -p 127.0.0.1::443 -p 127.0.0.1::8080 \
  -p 127.0.0.1::80 -e OWM_SITE=localhost -e TRAFFIC_UPSTREAM=127.0.0.1:1 "${site[@]}" \
  -v "$EMPTY/none:/srv/tiles:ro" -v "$EMPTY/none:/srv/map-assets:ro" \
  "$IMAGE" >/dev/null
HTTPS="localhost:$(host_port "$NAME-tls" 443)" # by name: Caddy picks the certificate by it
TLS_PLAIN="127.0.0.1:$(host_port "$NAME-tls" 8080)"
TLS_REDIRECT="127.0.0.1:$(host_port "$NAME-tls" 80)"
for _ in $(seq 1 30); do curl -skf -o /dev/null https://$HTTPS/ && break; sleep 0.5; done
tls="$(curl -sk -o /dev/null -w '%{http_code} HTTP/%{http_version}' https://$HTTPS/)"
[[ "$tls" == "200 HTTP/2" ]] && echo "ok   https://localhost/ -> $tls" || { echo "FAIL https://localhost/ -> $tls"; fail=1; }
plain="$(curl -s -o /dev/null -w '%{http_code}' http://$TLS_PLAIN/)"
[[ "$plain" == "200" ]] && echo "ok   :8080 next to TLS -> 200" || { echo "FAIL :8080 next to TLS -> $plain"; fail=1; }
redirect="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Host: localhost' http://$TLS_REDIRECT/x)"
[[ "$redirect" == "308 https://localhost/x" ]] && echo "ok   :80 -> $redirect" || { echo "FAIL :80 -> $redirect"; fail=1; }
# HSTS over TLS, on an error too, and never on plain HTTP
hsts() { curl -sk -o /dev/null -w '%header{strict-transport-security}' "${@:2}" "$1"; } # URL, curl's options
got="$(hsts https://$HTTPS/) $(hsts https://$HTTPS/api/nope)"
if [[ "$got" =~ ^max-age=[0-9]+\ max-age=[0-9]+$ ]]; then echo "ok   HSTS over TLS"; else echo "FAIL HSTS over TLS: '$got'"; fail=1; fi
got="$(hsts http://$TLS_PLAIN/)$(hsts http://$TLS_REDIRECT/x -H 'Host: localhost')"
[[ -z "$got" ]] && echo "ok   no HSTS on plain HTTP" || { echo "FAIL HSTS on plain HTTP: '$got'"; fail=1; }
# the SPA fallback must not swallow API misses
code="$(curl -s -o /dev/null -w '%{http_code}' http://$HTTP/api/nope)"
[[ "$code" == "404" ]] && echo "ok   /api/nope -> 404" || { echo "FAIL /api/nope -> $code"; fail=1; }
# the monitor reads every service's feeds through the gateway (no service here: 502 or 503)
for s in traffic places transit; do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://$HTTP/api/$s/v1/sources")"
  [[ "$code" == 50[23] ]] && echo "ok   /api/$s/v1/sources is passed on" || { echo "FAIL /api/$s/v1/sources -> $code"; fail=1; }
done
# the daily import loads some timetables from here (apps/transit/src/timetables.ts)
code="$(curl -s -o /dev/null -w '%{http_code}' "http://$HTTP/api/transit/v1/timetables/x.zip")"
[[ "$code" == 50[23] ]] && echo "ok   /api/transit/v1/timetables is passed on" || { echo "FAIL /api/transit/v1/timetables -> $code"; fail=1; }
# what the gateway wrote about them: the services' trouble, and nobody's question or address
curl -s -o /dev/null -A visitors-browser "http://$HTTP/api/traffic/v1/sources?q=visitors-question"
log="$(docker logs "$NAME" 2>&1)"
if grep -q "127.0.0.1:1: connect" <<<"$log" && ! grep -qE "visitors-|client_ip|remote_ip" <<<"$log"; then
  echo "ok   the error log names no visitor"
else
  echo "FAIL the error log: $(grep -E 'visitors-|client_ip|remote_ip' <<<"$log" | tail -1)"; fail=1
fi
# the queue for long searches nobody is waiting for (once: the image has the same Caddyfile)
[[ -n "${GATEWAY_IMAGE:-}" ]] || node "$ROOT/scripts/ci/smoke-route-queue.ts" "$IMAGE" || fail=1
# and the limits per client
[[ -n "${GATEWAY_IMAGE:-}" ]] || node "$ROOT/scripts/ci/smoke-limits.ts" "$IMAGE" || fail=1
exit $fail
