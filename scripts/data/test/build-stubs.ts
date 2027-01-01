import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll } from "vitest";

// Keep the command and exit status, without starving the tests beside other worktrees' builds.
export const NORMAL_PRIORITY =
  '[[ $1 == -n && ( $2 == 10 || $2 == 19 ) ]] || exit 1; shift 2; exec "$@"';

// Source the script for its file lists. A local push is a no-op. Only the tile suite
// builds the real bundle. Mixed search jobs transfer it but never run it.
const prepare = `
bundle=apps/web/scripts/build-shield-tiles.bundle.mjs
node() {
  if [[ $* != scripts/bundle-shield-builder.ts ]]; then
    "$NODE" "$@"
  elif [[ $SUITE == tiles ]]; then
    "$NODE" "$@" "$BUILD_DIR/$bundle"
  else
    mkdir -p "$BUILD_DIR/\${bundle%/*}"
    echo 'throw new Error("Unexpected shield build in a search test")' > "$BUILD_DIR/$bundle"
  fi
}
source "$0" local serve-box push
test -s "$BUILD_DIR/$bundle"
[[ $SUITE == search ]] || SEARCH_FILES=(scripts/data/import-geocoder.sh)
declare -A files=()
for f in "$0" scripts/data/swap-staged.sh "\${TILE_SCRIPTS[@]}" "\${SEARCH_FILES[@]}"; do
  [[ $f == "$bundle" ]] || files[$f]=1
done
cp --parents "\${!files[@]}" "$BUILD_DIR/"
`;

// Keep a private copy per test file. Otherwise the generated bundle changes a directory
// while pnpm check records it, and can be rewritten while another file's tar reads it.
export function remoteBuildScript(suite: "tiles" | "search") {
  const script = "scripts/data/remote-build.sh";
  let checkout = "";
  beforeAll(() => {
    checkout = mkdtempSync(join(tmpdir(), "owm-remote-scripts-"));
    execFileSync("bash", ["-ec", prepare, script], {
      cwd: resolve(import.meta.dirname, "../../.."),
      stdio: "pipe",
      env: {
        PATH: process.env.PATH,
        NODE: process.execPath,
        HOME: checkout,
        BUILD_DIR: checkout,
        SUITE: suite,
        STEPS: "tiles",
        DRY_RUN: "1",
        SSH: "false",
      },
    });
  });
  afterAll(() => rmSync(checkout, { recursive: true, force: true }));
  return () => join(checkout, script);
}

// Every build in this file can now send the same bundle. Other calls run the real node.
export const NODE_BUNDLES_ONCE = `
[[ $* == scripts/bundle-shield-builder.ts ]] || exec "${process.execPath}" "$@"
test -s scripts/build-shield-tiles.bundle.mjs
`;
