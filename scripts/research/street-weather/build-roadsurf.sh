#!/usr/bin/env bash
# RoadSurf + its example's main routine as one shared library with a C interface -> libroad.so
set -e; cd "$(dirname "$0")/RoadSurf"; F="../gfortran.sh -cpp -O2 -fPIC -Jobj -Isrc -w"
$F -c src/RoadSurfVariables.f90 -o obj/v.o; $F -c src/RoadSurf.f90 -o obj/m.o
i=0; for f in src/*.f90; do case $f in */RoadSurf.f90|*/RoadSurfVariables.f90) ;; *) i=$((i+1)); $F -c $f -o obj/s$i.o;; esac; done
$F -Iexamples/example1/src -c examples/example1/src/Simulation.f90 -o obj/z.o
L=$(cd ../gf/usr/lib64 && pwd)
gcc -shared -fno-lto -o ../libroad.so obj/*.o $L/libgfortran.so.5 -lquadmath -lm -Wl,-rpath,$L 2>/dev/null || gcc -shared -fno-lto -o ../libroad.so obj/*.o $L/libgfortran.so.5 -lm -Wl,-rpath,$L
