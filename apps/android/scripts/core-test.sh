#!/usr/bin/env bash
# Runs unit tests of the app's pure Kotlin code (core/) without Gradle: compiles core/ and the
# chosen tests with the Kotlin compiler from Gradle's cache, then runs them with JUnit.
# After an edit it compiles only what the edit affects. A full compile queues for an Android
# slot (docs/android.md#core-tests-without-gradle).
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
#   Worktrees of one clone share compiled classes. JUnit runs every time.
# - OWM_CORE_TEST_FULL=1 compiles everything from scratch.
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
# shared by the worktrees of this clone: compiled classes, fetched POMs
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
# (for awk: \. and \b differ between its versions)
android_import='^import (android|androidx|org[.]robolectric)[.]|^import org[.]openwebmap[.]app[.]([a-z]+[.]|(BuildConfig|R)([^A-Za-z0-9_]|$))'
own_import='^import org[.]openwebmap[.]app[.](core|testing)[.]'
plain_files() { # <dir> [maxdepth]: its .kt files that compile without Android
  find "$1" ${2:+-maxdepth "$2"} -name '*.kt' | sort | awk -v android="$android_import" -v own="$own_import" '
    {
      file = $0; needs = 0
      while ((getline line <file) > 0) if (line ~ android && line !~ own) { needs = 1; break }
      close(file)
      if (!needs) { print file; next }
      sub("^app/src/", "", file)
      print "core-test: left out " file " (needs Android or the app\047s other packages: Gradle only)" >"/dev/stderr"
    }'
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
# The compiled classes of every set of sources are kept for all worktrees of the clone, with
# what Kotlin's incremental compiler needs to continue from them. A run whose sources aren't
# there starts from the classes that differ least (mostly main's, or this checkout's before the
# last edit) and compiles only what the difference affects.
args=(-nowarn -no-stdlib -no-reflect -jvm-target 17 -module-name app -Xplugin="$plugin" -cp "$libs_cp")
sources=("${main_files[@]}" "${test_files[@]}")
driver_src=scripts/core-test/CoreCompile.java

# The incremental compiler comes with Kotlin's Gradle plugin. CI has no earlier classes to
# continue from: it uses the plain compiler.
ic_cp=""
if [[ -z ${CI:-} ]]; then
  ic_jars=()
  for artifact in kotlin-build-tools-{impl,api,cri-impl} kotlin-tooling-core kotlin-compiler-runner kotlin-daemon-client; do
    has_jar "$K" "$artifact" "$kotlin" || { ic_jars=() && break; }
    ic_jars+=("$(file_of "$K" "$artifact" "$kotlin" jar)")
  done
  ic_cp="$(IFS=: && printf '%s' "${ic_jars[*]}")"
  [[ -n $ic_cp ]] && command -v javac >/dev/null ||
    { ic_cp="" && echo "core-test: no javac or no kotlin-build-tools-impl $kotlin in Gradle's cache, every edit compiles everything" >&2; }
fi

# Everything but the sources that decides what comes out. Gradle's artifact paths include the
# jars' content hashes. Classes are never continued with another toolchain.
toolchain="$({
  printf '%s\n' "$compiler_cp" "$ic_cp" "${args[@]}"
  java -version 2>&1
  sha256sum scripts/core-test.sh ${ic_cp:+"$driver_src"}
} | sha256sum | cut -d' ' -f1)"
store="$shared/core-test-classes"
tools="$store/$toolchain"
states="$tools/states"
mkdir -p "$states" "$tools/locks"
touch "$tools"

manifest() { sha256sum "${sources[@]}"; } # also of uncommitted edits: "<hash>  <path>" lines
sources_now="$(manifest)"
key="$(printf '%s\n' "$sources_now" | sha256sum | cut -d' ' -f1)"
# <key>/classes.jar, and if another compile can continue from it <key>/ic.zip and <key>/sources
# (the manifest)
state="$states/$key"

run_again() { # start over, with the original paths and options: picks up edits and new classes
  # Drop the locks first: a job already in a slot may need this checkout or these classes.
  exec 7>&- 8>&- 9>&-
  [[ -z ${tmp:-} ]] || rm -rf "$tmp" "$new"
  cd "$here"
  exec "$@" "$android/scripts/core-test.sh" "${original[@]}"
}
nearest_state() { # "<bytes to compile> <bytes of all sources> <state>" of the state that differs least
  local lists=("$states"/*/sources)
  [[ -e ${lists[0]} ]] || return 0
  awk '
    function finish() {
      if (name == "") return
      cost = total - same + 1000 * gone # a removed file costs a look at what used it
      if (best == "" || cost < least) { best = name; least = cost }
    }
    FILENAME == ARGV[1] { size[$2] = $1; if ($2 != "total") total += $1; next }
    { path = substr($0, 67) }
    FILENAME == ARGV[2] { now[path] = $1; next }
    FNR == 1 { finish(); name = FILENAME; same = gone = 0 }
    !(path in now) { gone++; next }
    now[path] == $1 { same += size[path] }
    END { finish(); sub("/sources$", "", best); print least, total, best }
  ' <(wc -c "${sources[@]}") <(printf '%s\n' "$sources_now") "${lists[@]}"
}
clean_up() { # what nobody used for a while; the lock keeps it from states that are being copied
  local old
  exec 7>"$tools/.lock"
  if flock -n 7; then
    # the 60 used last stay (about 5 MB each)
    # (moved first: a kill must not leave a state with half its files)
    while IFS= read -r old; do
      mv "$old" "$tools/.new-old-$$" && rm -rf "$tools/.new-old-$$"
    done < <(ls -dt "$states"/* | tail -n +61)
    exec 7>&-
    # what killed runs left
    find "$tools" -mindepth 1 -maxdepth 1 -name '.new-*' -mtime +0 -exec rm -rf {} +
    find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'owm-core-compile-*' -user "$(id -u)" -mtime +0 -exec rm -rf {} +
    # other toolchains, and the jars that older versions of this script kept
    find "$store" -mindepth 1 -maxdepth 1 -mtime +7 -exec rm -rf {} +
    [[ ! -d $shared/core-test ]] || find "$shared/core-test" -maxdepth 1 -type f -mtime +7 -delete
  fi
  exec 7>&-
}

# one compile at a time for the same sources (256 locks, not a file for each key)
exec 8>"$tools/locks/${key:0:2}"
flock 8
if [[ -f $state/classes.jar && ${OWM_CORE_TEST_FULL:-} != 1 ]]; then
  [[ $(manifest) == "$sources_now" ]] || die "sources changed while waiting, run again"
  echo "core-test: reusing compiled Kotlin from this clone"
  touch -c "$state"
else
  seed="" bytes=0 all_bytes=0
  # held until the seed is copied
  exec 7>"$tools/.lock"
  flock -s 7
  if [[ -n $ic_cp && ${OWM_CORE_TEST_FULL:-} != 1 ]]; then
    read -r bytes all_bytes seed < <(nearest_state) || true
  fi
  # Compiling everything takes a minute of CPU time and about 1 GB. After a compiler update
  # all worktrees want that at once: they queue, and those that waited then continue from the
  # first one's classes. What an edit affects is far less and doesn't queue.
  if [[ -z $seed || $((bytes * 4)) -gt $all_bytes ]] && [[ ${OWM_HEAVY_LOCKED:-} != 1 ]]; then
    run_again "$android/../../scripts/dev/heavy-lock.sh" --profile android --
  fi
  # The compiler wants its 2500 class files unpacked (30 MB, while it runs). /tmp is in memory
  # on most Linux systems, which spares the disk writing and deleting them on every edit.
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/owm-core-compile-XXXXXXXX")"
  new="$(mktemp -d "$tools/.new-XXXXXXXX")"
  trap 'rm -rf "$tmp" "$new"' EXIT
  # A rebase can change and restore files while the compiler reads them.
  # Compile a private copy and verify that the copy itself matches the locked key.
  cp --parents "${sources[@]}" "$tmp"
  [[ $(cd "$tmp" && manifest) == "$sources_now" ]] || die "sources changed while copying, run again"
  mkdir "$tmp/state"
  if [[ -n $seed ]]; then
    mkdir "$tmp/seed"
    cp "$seed/classes.jar" "$seed/ic.zip" "$tmp/seed/"
    awk '{ path = substr($0, 67) } NR == FNR { had[path] = $1; next } had[path] != $1 { print path }' \
      "$seed/sources" <(printf '%s\n' "$sources_now") >"$tmp/changed"
    awk '{ path = substr($0, 67) } NR == FNR { now[path]; next } !(path in now) { print path }' \
      <(printf '%s\n' "$sources_now") "$seed/sources" >"$tmp/removed"
    touch -c "$seed"
  fi
  exec 7>&-

  # C1 only: for one short compile it is faster than C2 and takes a quarter of the CPU
  # Compiling the full suite can exhaust the 48 MiB code cache that JDK 21 gives C1.
  jvm=(-XX:TieredStopAtLevel=1 -XX:ReservedCodeCacheSize=96m)
  # (newer JDKs warn about the compiler's Unsafe and native calls; older ones don't know the flags)
  if java --sun-misc-unsafe-memory-access=allow -version >/dev/null 2>&1; then
    jvm+=(--sun-misc-unsafe-memory-access=allow)
    # (with this one the JVM can use only half of the archive below, without it doesn't warn there)
    [[ -n $ic_cp ]] || jvm+=(--enable-native-access=ALL-UNNAMED)
  fi
  if [[ -z $seed ]]; then
    echo "core-test: compiling ${#main_files[@]} files of core/ and ${#test_files[@]} test files (Kotlin $kotlin)"
  else
    # a few files: most of the compiler's methods run too rarely to be worth compiling even in C1
    jvm+=(-XX:CompileThresholdScaling=4)
    echo "core-test: compiling $(wc -l <"$tmp/changed") changed and $(wc -l <"$tmp/removed") removed files and what they affect (Kotlin $kotlin)"
  fi
  rc=0
  if [[ -z $ic_cp ]]; then
    (cd "$tmp" && java "${jvm[@]}" -XX:+UseParallelGC -cp "$compiler_cp" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
      "${args[@]}" -d state/classes.jar "${sources[@]}") || rc=$?
  else
    driver="$tools/core-compile.jar"
    if [[ ! -f $driver ]]; then
      javac -d "$tmp/driver" -cp "$ic_cp:$compiler_cp" "$driver_src"
      jar -cf "$new/core-compile.jar" -C "$tmp/driver" .
      mv -n "$new/core-compile.jar" "$driver" # (the archive below belongs to one jar)
    fi
    # The first full compile also stores the JVM's view of the compiler's classes (class data
    # sharing): later ones start faster and share that memory.
    archive="$tools/compiler.jsa"
    # Compiling everything fits in 512 MB. Without a limit the heap grows to 2 GB instead.
    # (no JVM log: it lists every class it can't archive)
    jvm+=(-XX:+UseSerialGC -Xmx640m -Xlog:disable)
    if [[ -f $archive ]]; then
      jvm+=(-XX:SharedArchiveFile="$archive")
    elif [[ -z $seed ]]; then
      jvm+=(-XX:ArchiveClassesAtExit="$new/compiler.jsa")
    fi
    printf '%s\n' "${args[@]}" >"$tmp/args"
    printf '%s\n' "${sources[@]}" >"$tmp/sources"
    java "${jvm[@]}" -cp "$driver:$ic_cp:$compiler_cp" CoreCompile "$tmp" || rc=$?
    [[ ! -f $new/compiler.jsa ]] || mv "$new/compiler.jsa" "$archive"
    printf '%s\n' "$sources_now" >"$tmp/state/sources"
  fi
  ((rc != 130 && rc != 143)) || die "interrupted"
  if ((rc != 0)) && [[ -n $seed ]]; then
    ((rc != 1)) || die "compile failed (incremental, OWM_CORE_TEST_FULL=1 compiles everything)"
    echo "core-test: the incremental compile broke (exit $rc), compiling everything" >&2
    # maybe damaged: no other run continues from it (another status: killed, out of memory …)
    ((rc != 2)) || mv "$seed" "$new/" 2>/dev/null || true
    export OWM_CORE_TEST_FULL=1
    run_again
  fi
  ((rc == 0)) || die "compile failed"
  # these classes belong to the verified copy, whatever happened in the checkout meanwhile
  mv "$tmp/state" "$new/state"
  sync "$new/state"/* # a crash or power cut must not leave a state with half its content
  [[ ! -e $state ]] || mv "$state" "$new/replaced"
  mv -T "$new/state" "$state"
  rm -rf "$tmp" "$new"
  trap - EXIT
  clean_up || true # (other runs delete their folders while it looks)
  [[ $(manifest) == "$sources_now" ]] || die "sources changed while compiling, run again"
fi
exec 8>&-

# --- run ---------------------------------------------------------------------------------
# the logic shared with the web app (Rust), which core/engine/ loads
engine="${build_dir:-$android/$out}/engine"
"$android/../../engine/build.sh" host "$engine"
cd app
bench_jvm=(-Xms512m -Xmx512m -Djava.library.path="$engine")
if [[ -n $build_dir ]]; then
  # a copy: the store drops classes nobody uses
  cp "$state/classes.jar" "$build_dir/bench.jar"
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
  exec java "${bench_jvm[@]}" -cp "$state/classes.jar:src/test/resources:src/main/assets:$libs_cp" "${bench[@]}"
fi
# assertions on, as in Gradle's test task: they also turn on kotlinx.coroutines' debug mode,
# which rethrows a copy of an exception that crosses withContext. C1 only, as for the compiler:
# the tests are done before C2's code pays off (all of them: 7 instead of 17 s of CPU time).
exec java -ea -XX:TieredStopAtLevel=1 -XX:+UseSerialGC -Djava.library.path="$engine" -cp "$state/classes.jar:src/test/resources:$libs_cp" org.junit.runner.JUnitCore "${classes[@]}"
