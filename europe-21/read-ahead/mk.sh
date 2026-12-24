#!/bin/bash
# mk.sh <name>: builds the library as it is and links cold as tools/<name>
cd "$(dirname "$0")"; ./build.sh 8 valhalla >build-out.log 2>&1 || { grep -E "error" -A3 build-out.log | head -30; exit 1; }
./tool.sh l cold && mv tools/cold tools/$1
