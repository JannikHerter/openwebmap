#!/usr/bin/env bash
# as the server's restricted key: rsync into data/transit/upload only
while [[ $1 == -* ]]; do case $1 in -i|-o) shift 2 ;; *) shift ;; esac; done
shift; cd "$(dirname "$0")/../data/transit/upload" && exec bash -c "$*"
