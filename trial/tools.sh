# tools.sh NAME [DEFINES]: in the build container, /w = sources, /t = trial, /b = where the programs go
set -e
N=$1; cd /w/motis/build
cc() { ninja -t commands "$1" | tail -1 | sed 's/^\S*buildcache //; s/ -Werror//; s/ -MD .*//'; }
ld() { ninja -t commands "$1" | tail -1 | sed 's/^: && //; s/ && :$//; s#^\S*buildcache ##'; }
B=$(cc deps/nigiri/CMakeFiles/nigiri-benchmark.dir/exe/benchmark.cc.o)
tool() { eval "$B $D -w -I/t -c /t/$1.cc -o /w/$1.o" && eval "$(ld nigiri-benchmark | sed "s#deps/nigiri/CMakeFiles/nigiri-benchmark.dir/exe/benchmark.cc.o#/w/$1.o#; s#-o deps/nigiri/nigiri-benchmark#-o /b/$1-$N#")"; }
D=$2
tool qbench & a=$!; tool ttmap & b=$!; c=; [ "$N" = old ] || { tool convert & c=$!; }
{ cat /t/pq_dump.cc /t/pq_full.cc; printf '#include "utl/progress_tracker.h"\nint main(int c, char** v) { auto const pt = utl::activate_progress_tracker("t"); auto const si = utl::global_progress_bars{true}; ::testing::InitGoogleTest(&c, v); return RUN_ALL_TESTS(); }\n'; } >/w/dump_main.cc
eval "$(cc deps/nigiri/CMakeFiles/nigiri-test.dir/test/routing/pong_minlookahead_test.cc.o) -w -I/t -c /w/dump_main.cc -o /w/dump_main.o"
ninja -j4 lib/libgtest.a lib/libgmock.a $(ninja -t query nigiri-test 2>/dev/null | grep -o '\S*ianatzdb-res\S*\.a' | sort -u) >/dev/null
eval "$(ld nigiri-test | tr ' ' '\n' | grep -v 'nigiri-test.dir/.*\.o$' | tr '\n' ' ' | sed "s#-o deps/nigiri/nigiri-test#/w/dump_main.o -o /b/dump-$N#")"
wait $a; wait $b; [ -z "$c" ] || wait $c
ls -la /b
