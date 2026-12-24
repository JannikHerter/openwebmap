#!/bin/bash
# ask.sh <binary> <set> <out>: all requests of a set without the slow disk, answers' hashes
cd "$(dirname "$0")"; sed "s#$PWD/mnt/#$PWD/files/#g" cfg.json > cfg-direct.json; OWM_BLOCK=${OWM_BLOCK:-15} lib/ld-linux-x86-64.so.2 --library-path lib tools/$1 cfg-direct.json $2 /dev/null 1 > $3
