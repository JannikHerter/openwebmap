# shellcheck shell=bash
# DuckDB's command line tool in the version our SQL is written for, to be sourced:
# `install_duckdb <folder>` puts it there unless it is there already and sets DUCKDB.
# (build-overture.sh, download-addresses.sh; CI's tests: scripts/ci/install-test-tools.sh)
DUCKDB_VERSION="2.0.1"
DUCKDB_SHA256="b676268be4d39e4e41a904442c9796c9914e645cc085c7505f048f2c992b5eca"
# the arm64 build of the same version, only for CI (scripts/ci/install-test-tools.sh)
# shellcheck disable=SC2034
DUCKDB_SHA256_ARM64="84e37891fcc45c887e30220f51a4914995cd8174139e87f8efd311ac83c956a7"

install_duckdb() { # folder
  DUCKDB="$1/duckdb"
  if [[ -x $DUCKDB && "$("$DUCKDB" -no-agent --version 2>/dev/null)" == "v$DUCKDB_VERSION "* ]]; then
    return 0
  fi
  [[ "$(uname -sm)" == "Linux x86_64" ]] || { echo "DuckDB is fetched for Linux x86_64 only" >&2; return 1; }
  echo "==> $(date +%H:%M:%S) DuckDB $DUCKDB_VERSION"
  local part
  mkdir -p "$1" && part="$(mktemp -d "$1/.duckdb.XXXXXX")" || return 1
  # (each step checked by hand: `set -e` doesn't apply in a function called with `||`)
  if curl -fsSL --retry 3 -o "$part/duckdb.tar.gz" \
    "https://github.com/duckdb/duckdb/releases/download/v$DUCKDB_VERSION/duckdb-cli-linux-amd64.tar.gz" &&
    echo "$DUCKDB_SHA256  $part/duckdb.tar.gz" | sha256sum -c --quiet &&
    tar -xzf "$part/duckdb.tar.gz" -C "$part" duckdb &&
    mv "$part/duckdb" "$DUCKDB"; then
    rm -r "$part"
  else
    rm -r "$part"
    echo "DuckDB $DUCKDB_VERSION could not be installed" >&2
    return 1
  fi
}

# The releases Overture's public bucket has now, oldest first (S3 keeps one for about 60 days).
overture_releases() {
  curl -fsS --retry 3 --max-time 60 \
    "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/?list-type=2&prefix=release/&delimiter=/" |
    grep -o 'release/[0-9][0-9.-]*/' | cut -d/ -f2 | sort -V
}

# SQL to read that bucket (public, so without credentials)
# shellcheck disable=SC2034 # read by the scripts that source this file
OVERTURE_S3_SQL=".output /dev/null
INSTALL httpfs; LOAD httpfs;
CREATE SECRET overture (TYPE s3, PROVIDER config, REGION 'us-west-2');
.output"
