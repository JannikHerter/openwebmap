import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

// Only skip known independent changes. In particular a workspace's package.json or
// Vite config, shared code, gateway config, scripts and CI changes get both checks.
function independent(path: string) {
  return (
    /^apps\/(traffic|transit|geocoder|signs|tiles)\/(src|test)\//.test(path) ||
    /^apps\/android\/app\/src\/(main\/java|test\/java|androidTest)\//.test(path) ||
    // (not owm-core, owm-search, owm-route with what they read, owm-ffi and what sets up their build: WebAssembly in the web app)
    /^engine\/(tools|crates\/owm-heights)\/.*\.(rs|toml)$/.test(path) ||
    /^docs\/.*\.md$/.test(path)
  );
}

export function webChecks(paths: string[]) {
  // Web tests also import Places code and read Android's assets and shared fixtures.
  const other = paths.filter((path) => !independent(path));
  return {
    tests: other.length > 0,
    build: other.some((path) => !/^apps\/(places\/(src|test)|android\/app\/src)\//.test(path)),
  };
}

if (import.meta.main) {
  // ci.yml calls this only for PRs into main. Compare the merge with its first
  // parent, including both names of a move, even for paths containing newlines.
  const diff = execFileSync(
    "git",
    ["diff", "--name-only", "-z", "--no-renames", "HEAD^1", "HEAD"],
    {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  const { tests, build } = webChecks(diff.split("\0").filter(Boolean));
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error("Missing GITHUB_OUTPUT");
  if (!tests) console.log("Skipping unchanged web unit tests");
  if (!build) console.log("Skipping unchanged web build, gateway smoke test and bundle sizes");
  appendFileSync(output, `skip_tests=${!tests}\nskip_build=${!build}\n`);
}
