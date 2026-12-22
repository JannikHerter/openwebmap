#!/usr/bin/env bash
# Runs unit tests of the app's pure Kotlin code (core/) without Gradle: compiles core/ and the
# chosen tests with the Kotlin compiler from Gradle's cache, then runs them with JUnit.
# A cold run queues for an Android slot and takes about half a minute once started.
# Cached runs skip the queue (docs/android.md#core-tests-without-gradle).
#
#   apps/android/scripts/core-test.sh [<test> …]
#   apps/android/scripts/core-test.sh --bench [<scenario prefix> …]   # host timings, not device tests
#   apps/android/scripts/core-test.sh --bench-build <folder>   # only build them: <folder>/run starts them
#
# --bench-build writes the compiled benchmarks to <folder>/bench.jar and a script <folder>/run
# that runs them with the JVM settings of --bench (arguments as for --bench, plus --json). CI's
# A/B job (scripts/ci/android-bench-ab.sh) builds two revisions with it and runs them in turns.
#
# <test>: a test class (NavigationSessionTest or org.openwebmap.app.core.nav.NavigationSessionTest),
# a test file, or a folder of tests (app/src/test/java/org/openwebmap/app/core/nav). Without
# one: every core test that can run here.
#
# - Compiles all of core/ in app/src/main, the test packages the chosen tests are in, and
#   testing/ (FakeHttp, fixtures …), with the serialization plugin.
# - Leaves out files that import Android (android.*, androidx.*, Robolectric) or the app's
#   other packages (ui, data, …): those tests run only with Gradle, the script lists them.
# - Versions: Kotlin, kotlinx, JUnit and OkHttp (core/ parses links with its HttpUrl) from
#   gradle/libs.versions.toml, the compiler's own libraries from its POM files, all from
#   ~/.gradle/caches. A version Gradle hasn't downloaded yet (after a dependency update): run
#   a Gradle build once. A POM Gradle's cache lacks (its cleanup drops them, as on CI) is
#   fetched from Maven Central (Google's mirror first) into the clone's owm-cache.
# - Runs in app/ with app/src/test/resources on the classpath, as Gradle does.
#   Worktrees of one clone reuse the jar for identical inputs. JUnit runs every time.
set -euo pipefail

usage() {
  sed -n '2,/^set -e/p' "$0" | sed '$d; s/^# \{0,1\}//'
  exit 0
}
die() {
  echo "core-test: $*" >&2
  exit 1
}
[[ ${1:-} == -h || ${1:-} == --help ]] && usage

android="$(cd "$(dirname "$0")/.." && pwd -P)"
here="$PWD"
original=("$@")
cd "$android"
cache="${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1"
[[ $cache == /* ]] || cache="$android/$cache"
main_src=app/src/main/java/org/openwebmap/app
test_src=app/src/test/java/org/openwebmap/app
out=build/core-test
# shared by the worktrees of this clone: compiled jars, fetched POMs
shared="$(git rev-parse --path-format=absolute --git-common-dir)/owm-cache"
poms="$shared/poms"
mkdir -p "$out"
# one run at a time per checkout (they share build/core-test)
exec 9>"$out/.lock"
flock -n 9 || { echo "core-test: waiting for the other run in this checkout" >&2 && flock 9; }

# --- jars --------------------------------------------------------------------------------
version() { # <key> from [versions] in the catalog
  sed -n "s/^$1 *= *\"\([^\"]*\)\".*/\1/p" gradle/libs.versions.toml | head -1
}
kotlin="$(version kotlin)" coroutines="$(version kotlinxCoroutines)"
serialization="$(version kotlinxSerialization)" junit="$(version junit)" okhttp="$(version okhttp)"
[[ -n $kotlin && -n $coroutines && -n $serialization && -n $junit && -n $okhttp ]] ||
  die "can't read the versions from gradle/libs.versions.toml"

# (called in $(…): what's missing goes to a file)
: >"$out/missing"
file_of() { # <group> <artifact> <version> <ext>: the file in Gradle's cache
  local f
  f="$(find "$cache/$1/$2/$3" -name "$2-$3.$4" -print -quit 2>/dev/null)"
  [[ -n $f ]] || echo "$1:$2:$3" >>"$out/missing"
  printf '%s' "$f"
}
pom_deps() { # <pom>: "group artifact version" of its compile/runtime dependencies
  awk '
    # not the dependencies of plugins, profiles, managed versions, nor exclusions
    /<(dependencyManagement|build|profiles|reporting|exclusions)>/ { skip++ }
    /<\/(dependencyManagement|build|profiles|reporting|exclusions)>/ { skip--; next }
    skip { next }
    /<dependency>/ { g = a = v = s = o = ""; dep = 1; next }
    dep && /<groupId>/ { g = $0; gsub(/.*<groupId>|<\/groupId>.*/, "", g) }
    dep && /<artifactId>/ { a = $0; gsub(/.*<artifactId>|<\/artifactId>.*/, "", a) }
    dep && /<version>/ { v = $0; gsub(/.*<version>|<\/version>.*/, "", v) }
    dep && /<scope>/ { s = $0; gsub(/.*<scope>|<\/scope>.*/, "", s) }
    dep && /<optional>true/ { o = 1 }
    /<\/dependency>/ {
      dep = 0
      if (s != "test" && s != "provided" && s != "import" && s != "system" && !o) print g, a, v
    }' "$1"
}
fetch_pom() { # <group> <artifact> <version>: a POM Gradle's cache lacks, from Maven Central
  # Gradle reads dependencies from its own metadata store, and its cache cleanup drops POMs
  # it didn't read (CI's cache, setup-gradle): without them the compiler misses its own
  # dependencies. Only the POM, once per clone. Google's mirror of Central first: Central
  # answers parallel CI jobs with 429 (Too Many Requests).
  local f="$poms/$1/$2-$3.pom" path="${1//.//}/$2/$3/$2-$3.pom" mirror
  if [[ ! -s $f ]]; then
    mkdir -p "${f%/*}"
    for mirror in https://maven-central.storage-download.googleapis.com/maven2 https://repo.maven.apache.org/maven2; do
      if curl -fsSL --retry 3 -o "$f.$$" "$mirror/$path"; then
        mv "$f.$$" "$f"
        echo "core-test: fetched the POM of $1:$2:$3 (not in Gradle's cache)" >&2
        break
      fi
    done
    rm -f "$f.$$"
  fi
  if [[ -s $f ]]; then printf '%s' "$f"; fi
}
has_jar() { # <group> <artifact> <version>
  [[ -n "$(find "$cache/$1/$2/$3" -name "$2-$3.jar" -print -quit 2>/dev/null)" ]]
}
newest() { # <group> <artifact>: the newest version in the cache that has its jar
  local v
  while IFS= read -r v; do
    has_jar "$1" "$2" "$v" && printf '%s' "$v" && return
  done < <(ls "$cache/$1/$2" 2>/dev/null | sort -rV)
}
classpath() { # <group:artifact:version> …: the jars with their dependencies; the first version of an artifact wins
  local -A seen=()
  local queue=("$@") jars=() g a v pom found n=$# transitive=""
  while ((${#queue[@]})); do
    IFS=: read -r g a v <<<"${queue[0]}"
    queue=("${queue[@]:1}")
    ((n-- > 0)) || transitive=1
    [[ -n ${seen[$g:$a]:-} ]] && continue
    seen[$g:$a]=1
    # kotlin-stdlib holds these since Kotlin 1.8 (jdk7, jdk8) and 2.0 (common), as Gradle aligns them
    [[ $g == org.jetbrains.kotlin && $a =~ ^kotlin-stdlib-(jdk7|jdk8|common)$ ]] && continue
    if [[ $v == *'$'* || -z $v ]]; then # a version from a property: any version in the cache
      v="$(newest "$g" "$a")"
    fi
    if [[ -z $transitive ]] || has_jar "$g" "$a" "$v"; then
      jars+=("$(file_of "$g" "$a" "$v" jar)")
    # A multiplatform root (okio) has no jar. Follow its requested POM to the JVM part
    # even when an older release of the root has a jar in the cache.
    elif [[ -z $(newest "$g" "$a-jvm") ]]; then
      # a dependency's dependency that Gradle resolved to another version (the highest asked
      # for): it downloaded only that one's jar
      found="$(newest "$g" "$a")"
      [[ -n $found ]] && v="$found"
      jars+=("$(file_of "$g" "$a" "$v" jar)")
    fi
    pom="$(find "$cache/$g/$a/$v" -name "$a-$v.pom" -print -quit 2>/dev/null)"
    [[ -n $pom ]] || pom="$(fetch_pom "$g" "$a" "$v")"
    [[ -n $pom ]] || continue
    while read -r dg da dv; do queue+=("$dg:$da:$dv"); done < <(pom_deps "$pom")
  done
  local IFS=:
  printf '%s' "${jars[*]}"
}
K=org.jetbrains.kotlin X=org.jetbrains.kotlinx
compiler_cp="$(classpath "$K:kotlin-compiler-embeddable:$kotlin" "$K:kotlin-stdlib:$kotlin")"
plugin="$(file_of "$K" kotlin-serialization-compiler-plugin-embeddable "$kotlin" jar)"
libs_cp="$(classpath "$K:kotlin-stdlib:$kotlin" \
  "$X:kotlinx-coroutines-core-jvm:$coroutines" "$X:kotlinx-coroutines-test-jvm:$coroutines" \
  "$X:kotlinx-serialization-core-jvm:$serialization" "$X:kotlinx-serialization-json-jvm:$serialization" \
  "junit:junit:$junit" "com.squareup.okhttp3:okhttp:$okhttp")"
if [[ -s $out/missing ]]; then
  die "not in Gradle's cache: $(sort -u "$out/missing" | tr '\n' ' ')(run a Gradle build once, e.g. :app:testDebugUnitTest)"
fi

# --- sources -----------------------------------------------------------------------------
# what needs Android or the app's other packages (ui, data, car …) compiles only with Gradle
android_import='^import (android|androidx|org\.robolectric)\.|^import org\.openwebmap\.app\.([a-z]+\.|(BuildConfig|R)\b)'
own_import='^import org\.openwebmap\.app\.(core|testing)\.'
needs_android() { grep -qE "$android_import" "$1" && grep -E "$android_import" "$1" | grep -qvE "$own_import"; }
plain_files() { # <dir> [maxdepth]: its .kt files that compile without Android
  local f
  while IFS= read -r f; do
    if needs_android "$f"; then
      echo "core-test: left out ${f#app/src/} (needs Android or the app's other packages: Gradle only)" >&2
    else
      printf '%s\n' "$f"
    fi
  done < <(find "$1" ${2:+-maxdepth "$2"} -name '*.kt' | sort)
}
mapfile -t main_files < <(plain_files "$main_src/core")

# the chosen test files and the test packages they are in
chosen=() classes=()
bench=() build_dir=""
if [[ ${1:-} == --bench-build ]]; then
  (($# == 2)) || die "usage: core-test.sh --bench-build <folder>"
  build_dir="$(cd "$here" && mkdir -p "$2" && cd "$2" && pwd -P)"
  set -- --bench
fi
if [[ ${1:-} == --bench ]]; then
  bench=(org.openwebmap.app.benchmarks.RunnerKt "${@:2}")
  main_files+=("$main_src/map/StyleLayers.kt" app/src/androidTest/java/org/openwebmap/app/RouteReplay.kt benchmarks/*.kt)
  set -- "$test_src/testing/Fakes.kt"
fi
class_of() { # <test file>: its class name
  local pkg
  pkg="$(sed -n 's/^package \([a-zA-Z0-9_.]*\).*/\1/p' "$1" | head -1)"
  printf '%s.%s' "$pkg" "$(basename "$1" .kt)"
}
if (($# == 0)); then
  set -- "$test_src/core"
fi
for arg in "$@"; do
  p=""
  if [[ $arg == /* ]]; then p="$arg"; elif [[ -e $here/$arg ]]; then p="$here/$arg"; elif [[ -e $arg ]]; then p="$android/$arg"; fi
  if [[ -n $p && -e $p ]]; then
    p="$(realpath "$p")"
    [[ $p == "$android/$test_src/"* ]] || die "$arg isn't in $test_src"
    mapfile -t -O "${#chosen[@]}" chosen < <(find "${p#"$android"/}" -name '*.kt' | sort)
  else
    name="${arg//.//}"
    mapfile -t found < <(find "$test_src" -path "*/${name}.kt" | sort)
    ((${#found[@]} == 1)) || die "${#found[@]} test files match $arg: ${found[*]}"
    chosen+=("${found[0]}")
  fi
done
test_files=()
while IFS= read -r dir; do
  mapfile -t -O "${#test_files[@]}" test_files < <(plain_files "$dir" 1)
done < <({
  echo "$test_src/testing"
  for f in "${chosen[@]}"; do dirname "$f"; done
} | sort -u)
declare -A compiled=()
for f in "${test_files[@]}"; do compiled[$f]=1; done
for f in "${chosen[@]}"; do
  [[ -n ${compiled[$f]:-} ]] && grep -q '@Test' "$f" && classes+=("$(class_of "$f")")
done
((${#classes[@]} + ${#bench[@]})) || die "no test class to run here among: $*"

# --- compile -----------------------------------------------------------------------------
args=(-nowarn -no-stdlib -no-reflect -jvm-target 17 -module-name app -Xplugin="$plugin" -cp "$libs_cp")
sources=("${main_files[@]}" "${test_files[@]}")
# Gradle's artifact paths include the jar content hashes. Include the compiler itself,
# JVM version and each source path and hash, even for an uncommitted edit.
input_key() {
  {
    printf '%s\n' "$compiler_cp" "${args[@]}"
    java -version 2>&1
    sha256sum scripts/core-test.sh "${sources[@]}"
  } | sha256sum | cut -d' ' -f1
}
store="$shared/core-test"
mkdir -p "$store"
key="$(input_key)"
jar="$store/$key.jar"
exec 8>"$jar.lock"
flock 8
if [[ -f $jar ]]; then
  [[ $(input_key) == "$key" ]] || die "sources changed while waiting, run again"
  echo "core-test: reusing compiled Kotlin from this clone"
  touch "$jar"
elif [[ ${OWM_HEAVY_LOCKED:-} != 1 ]]; then
  # Different jars can otherwise start a compiler each across all worktrees. Drop both
  # locks before queueing: a job already in a slot may need this checkout or jar.
  # Restart with the original paths and options to pick up edits and newly cached jars.
  exec 8>&- 9>&-
  cd "$here"
  exec "$android/../../scripts/dev/heavy-lock.sh" --profile android -- \
    "$android/scripts/core-test.sh" "${original[@]}"
else
  echo "core-test: compiling ${#main_files[@]} files of core/ and ${#test_files[@]} test files (Kotlin $kotlin)"
  tmp="$(mktemp -d "$store/.building-XXXXXXXX")"
  trap 'rm -rf "$tmp"' EXIT
  # A rebase can change and restore files between the two checkout hashes.
  # Compile a private copy and verify that the copy itself matches the locked key.
  cp --parents scripts/core-test.sh "${sources[@]}" "$tmp"
  [[ $(cd "$tmp" && input_key) == "$key" ]] || die "sources changed while copying, run again"
  # C1 only: for one short compile it is faster than C2 and takes a quarter of the CPU
  # Compiling the full suite can exhaust the 48 MiB code cache that JDK 21 gives C1.
  jvm=(-XX:TieredStopAtLevel=1 -XX:+UseParallelGC -XX:ReservedCodeCacheSize=96m)
  # (newer JDKs warn about the compiler's Unsafe and native calls; older ones don't know the flags)
  if java --sun-misc-unsafe-memory-access=allow -version >/dev/null 2>&1; then
    jvm+=(--sun-misc-unsafe-memory-access=allow --enable-native-access=ALL-UNNAMED)
  fi
  (cd "$tmp" && java "${jvm[@]}" -cp "$compiler_cp" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
    "${args[@]}" -d classes.jar "${sources[@]}") ||
    die "compile failed"
  [[ $(input_key) == "$key" ]] || die "sources changed while compiling, run again"
  mv "$tmp/classes.jar" "$jar"
  rm -rf "$tmp"
  trap - EXIT
  find "$store" -maxdepth 1 -name '*.jar' -mtime +7 -delete
fi
exec 8>&-

# --- run ---------------------------------------------------------------------------------
cd app
bench_jvm=(-Xms512m -Xmx512m)
if [[ -n $build_dir ]]; then
  # a copy: the store drops jars after a week
  cp "$jar" "$build_dir/bench.jar"
  {
    echo '#!/usr/bin/env bash'
    echo "# the host benchmarks of $(git rev-parse --short HEAD 2>/dev/null || echo '?'), built by core-test.sh --bench-build"
    printf 'cd %q && exec java' "$PWD"
    printf ' %q' "${bench_jvm[@]}" -cp "$build_dir/bench.jar:$PWD/src/test/resources:$PWD/src/main/assets:$libs_cp" "${bench[0]}"
    printf ' "$@"\n'
  } >"$build_dir/run"
  chmod +x "$build_dir/run"
  echo "core-test: built $build_dir/run"
  exit 0
fi
if ((${#bench[@]})); then
  exec java "${bench_jvm[@]}" -cp "$jar:src/test/resources:src/main/assets:$libs_cp" "${bench[@]}"
fi
# assertions on, as in Gradle's test task: they also turn on kotlinx.coroutines' debug mode,
# which rethrows a copy of an exception that crosses withContext
exec java -ea -cp "$jar:src/test/resources:$libs_cp" org.junit.runner.JUnitCore "${classes[@]}"
