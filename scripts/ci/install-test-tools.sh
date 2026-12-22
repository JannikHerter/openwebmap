#!/usr/bin/env bash
# Puts the tools that some tests run into data/bin, in the versions the data scripts install:
# pmtiles (scripts/data/download.sh) and DuckDB's command line tool (scripts/data/build-overture.sh).
# For CI: without them those tests are skipped.
set -euo pipefail
cd "$(dirname "$0")/../.."
version() { sed -n "s/^$1=\"\(.*\)\"\$/\1/p" "$2"; } # variable, script
mkdir -p data/bin
case "$(uname -m)" in
  x86_64) pmtiles=x86_64 duckdb=amd64 sha=DUCKDB_SHA256 ;;
  aarch64) pmtiles=arm64 duckdb=arm64 sha=DUCKDB_SHA256_ARM64 ;; # CI's check job
  *) echo "no test tools for $(uname -m)" >&2; exit 1 ;;
esac

v="$(version PMTILES_VERSION scripts/data/download.sh)"
curl -fsSL "https://github.com/protomaps/go-pmtiles/releases/download/v${v}/go-pmtiles_${v}_Linux_${pmtiles}.tar.gz" |
  tar -xz -C data/bin pmtiles
data/bin/pmtiles version

v="$(version DUCKDB_VERSION scripts/data/build-overture.sh)"
zip="$(mktemp)"
curl -fsSL -o "$zip" "https://github.com/duckdb/duckdb/releases/download/v${v}/duckdb-cli-linux-${duckdb}.tar.gz"
echo "$(version "$sha" scripts/data/build-overture.sh)  $zip" | sha256sum -c
tar -xzf "$zip" -C data/bin duckdb
rm "$zip"
data/bin/duckdb -no-agent --version
