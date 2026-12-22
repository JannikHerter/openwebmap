#!/usr/bin/env bash
# Puts the tools that some tests run into data/bin, in the versions the data scripts install:
# pmtiles (scripts/data/download.sh) and DuckDB's command line tool (scripts/data/build-overture.sh).
# For CI: without them those tests are skipped.
set -euo pipefail
cd "$(dirname "$0")/../.."
version() { sed -n "s/^$1=\"\(.*\)\"\$/\1/p" "$2"; } # variable, script
mkdir -p data/bin

v="$(version PMTILES_VERSION scripts/data/download.sh)"
curl -fsSL "https://github.com/protomaps/go-pmtiles/releases/download/v${v}/go-pmtiles_${v}_Linux_x86_64.tar.gz" |
  tar -xz -C data/bin pmtiles
data/bin/pmtiles version

v="$(version DUCKDB_VERSION scripts/data/build-overture.sh)"
zip="$(mktemp)"
curl -fsSL -o "$zip" "https://github.com/duckdb/duckdb/releases/download/v${v}/duckdb-cli-linux-amd64.tar.gz"
echo "$(version DUCKDB_SHA256 scripts/data/build-overture.sh)  $zip" | sha256sum -c
tar -xzf "$zip" -C data/bin duckdb
rm "$zip"
data/bin/duckdb -no-agent --version
