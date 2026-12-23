set -euo pipefail
mkdir -p out
node trial/str.ts | tee out/str.txt
