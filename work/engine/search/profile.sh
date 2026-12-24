# Where one request spends its instructions (counted, so other load doesn't matter).
#   profile.sh SEARCH-PACK PACK URL [LINES]
out=$(dirname "$0")/log/callgrind.$$
valgrind --tool=callgrind --callgrind-out-file="$out" "$1" ask --pack "$2" "$3" 2>&1 | grep -E "Collected|Traffic" | cut -c1-200
callgrind_annotate --inclusive=yes "$out" 2>/dev/null | grep -E "^ *[0-9,]+ \(" | sed -E 's/\?\?\?://; s/\[.*search-pack\]//' | grep -E "owm_|text::|miniz|alloc|serde|unicode|memcmp|memcpy|malloc|free" | sed -E "s#/home/[^ ]*/(crates|src)/##; s#/rustc/[0-9a-f]*/library/##" | cut -c1-140 | head -"${4:-45}"
echo "--- exclusive"
callgrind_annotate "$out" 2>/dev/null | grep -E "^ *[0-9,]+ \(" | sed -E 's/\[.*search-pack\]//' | cut -c1-150 | head -22
rm "$out"
