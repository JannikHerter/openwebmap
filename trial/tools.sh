# tools.sh NAME TOOL…: in the build container, /w = sources, /t = trial, /b = where the programs go
set -e
N=$1; shift; cd /w/motis/build
cc() { ninja -t commands "$1" | tail -1 | sed 's/^\S*buildcache //; s/ -Werror//; s/ -MD .*//'; }
ld() { ninja -t commands "$1" | tail -1 | sed 's/^: && //; s/ && :$//; s#^\S*buildcache ##'; }
O=deps/nigiri/CMakeFiles/nigiri-benchmark.dir/exe/benchmark.cc.o; B=$(cc $O)
P=; for x; do { eval "$B -w -I/t -c /t/$x.cc -o /w/$x.o" && eval "$(ld nigiri-benchmark | sed "s#$O#/w/$x.o#; s#-o deps/nigiri/nigiri-benchmark#-o /b/$x-$N#")"; } & P="$P $!"; done
for x in $P; do wait $x; done; ls -la /b
