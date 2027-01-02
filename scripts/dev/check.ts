import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { cacheDir, fingerprint } from "./cache.ts";
import { type Check, verifier } from "./recorded.ts";

function run(cmd: string, ...args: string[]) {
  execFileSync(cmd, args, { stdio: "inherit" });
}

if (
  process.env.CI ||
  process.env.OWM_CACHE === "0" ||
  process.platform !== "linux" ||
  !existsSync(".git")
) {
  run("pnpm", "typecheck");
  run("pnpm", "test");
} else {
  // All projects import from packages/. A few tests also use files from outside
  // their workspace (e.g. the web style export and places' map palette). Vitest loads the
  // configs of all projects.
  const common = [
    "packages",
    "scripts",
    "infra",
    ":(glob)apps/*/*.ts",
    ":(glob)apps/*/*.json",
    "apps/web/scripts/test-workers.ts",
    "apps/web/scripts/vitest-setup.ts",
    "apps/web/src/map/basemap/sprite-version.ts",
  ];
  // Which files a check reads is recorded (recorded.ts). These lists count where that fails.
  const verify = verifier(process.cwd(), cacheDir());
  // Vitest's module cache would hide which files a transform read.
  const vitest = ["vitest", "run", "--fsModuleCache=false", "--project"];
  const extra: Record<string, string[]> = {
    "apps/transit": [
      "apps/web/src/transit/fixtures/plan-koeln-duesseldorf.json",
      "apps/android/app/src/test/resources/fixtures/transit/updates.json",
    ],
    "apps/web": [
      "engine",
      "apps/android/app/src/test/resources/fixtures",
      "apps/android/app/src/main/assets/style",
      "apps/android/app/src/main/assets/offline/sprites",
      "apps/places/src",
    ],
    "apps/places": ["apps/web/src/map/basemap/palette.ts"],
  };
  for (const dir of ["packages", "apps"]) {
    for (const entry of readdirSync(dir)) {
      const workspace = join(dir, entry);
      const manifest = join(workspace, "package.json");
      if (!existsSync(manifest)) continue;
      const { name, scripts } = JSON.parse(readFileSync(manifest, "utf8"));
      const inputs = [...common, workspace, ...(extra[workspace] ?? [])];
      const wide = () => fingerprint(inputs);
      // --run: package.json's script without pnpm, which reads every workspace's manifest
      const typecheck = { cwd: workspace, command: ["node", "--run", "typecheck"] };
      if (scripts?.typecheck)
        await verify(
          `${workspace}/typecheck`,
          [{ name: `${workspace}/typecheck`, ...typecheck }],
          wide,
        );
      const test = { name: `${workspace}/test`, cwd: ".", command: [...vitest, name] };
      await verify(test.name, [test], wide);
    }
  }
  // The script tests run on fixtures. Include the real files they compare
  // (licence dates and Wikipedia summaries) and the installed PMTiles and DuckDB tools.
  const inputs = [
    ...common,
    "apps/web/public",
    // terrain-credits.ts writes its table
    "docs/data-sources/terrain.md",
    "apps/android/app/src/main/java/org/openwebmap/app/core/geo/RegionData.kt",
    "apps/android/app/src/main/java/org/openwebmap/app/core/api/TransitCredits.kt",
    "apps/transit/src/publishers.ts",
    "apps/places/src/sources.ts",
    "apps/android/app/src/main/res",
    "apps/android/scripts/compare-performance.ts",
    "apps/android/scripts/core-test.sh",
    "apps/android/scripts/emulator-test.sh",
    "apps/android/scripts/core-test",
    "apps/android/scripts/light-avd.sh",
    // The remote-build tests send keep.json and bundle the shield code with its imports.
    "apps/tiles/keep.json",
    "apps/web/scripts/build-shield-tiles.ts",
    "apps/web/scripts/bundle-shield-builder.ts",
    ":(glob)apps/web/src/map/basemap/shield*.ts",
    "apps/web/scripts/size-metrics.ts",
    // android-perf's verdict, on the web job's
    "apps/android/scripts/host-bench-verdict.ts",
    "apps/android/scripts/host-bench-compare.ts",
    "apps/web/scripts/bench-verdict.ts",
    // The waits benchmark asks for the charging sources credited by this build.
    "apps/web/src/charging/sources.ts",
    "apps/geocoder/eval",
    // download-addresses.sh runs the real converter and its register parsers.
    "apps/geocoder/addresses/convert.ts",
    "apps/geocoder/addresses/registers.ts",
    "apps/geocoder/addresses/overture.ts",
    // the Overture categories are POI kinds of the map's, and the apps' sources the SQL's
    "apps/web/src/map/basemap/pois.ts",
    "apps/web/src/place/overture.ts",
    "apps/android/app/src/main/java/org/openwebmap/app/core/place/Overture.kt",
    "apps/web/src/map/basemap/palette.ts",
    // the translations' tables: both apps' texts, and what is generated from them
    "apps/web/src/lib/languages.ts",
    "apps/web/src/lib/locales",
    "apps/web/src/place/osmLabels.ts",
    "apps/web/src/place/attributes.ts",
    "apps/web/src/ui/missingPlace.ts",
    "apps/android/app/src/main/java/org/openwebmap/app/core/text",
    "apps/android/app/src/main/translations",
  ];
  const wide = () => {
    const tools = ["data/bin/pmtiles", "data/bin/duckdb"].map((path) => {
      const tool = statSync(path, { throwIfNoEntry: false });
      return [tool?.ino, tool?.mtimeMs, tool?.mode];
    });
    return createHash("sha256")
      .update(fingerprint(inputs))
      .update(JSON.stringify(tools))
      .digest("hex");
  };
  // Each file on its own: most test one script, and only its files count for it.
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--deduplicate",
      ":(glob)scripts/**/*.test.ts",
    ],
    { encoding: "utf8" },
  );
  // They talk to systemd, read .git or use the recorder themselves.
  const unrecorded = /^scripts\/dev\/test\/(heavy-lock(-job|-watchdog)?|wait|recorded)\.test\.ts$/;
  // The big ones first: they take longest, and one that starts last keeps the check waiting.
  const all = files
    .split("\n")
    .filter((file) => file && existsSync(file))
    .sort((a, b) => statSync(b).size - statSync(a).size);
  const checks: Check[] = all
    .filter((file) => !unrecorded.test(file))
    .map((file) => ({
      name: file,
      cwd: ".",
      command: [...vitest, "scripts"],
      env: { ...process.env, OWM_SCRIPT_TEST: file },
    }));
  const others: Check = {
    name: "scripts",
    cwd: ".",
    command: [...vitest, "scripts"],
    env: { ...process.env, OWM_SCRIPT_TEST: all.filter((file) => unrecorded.test(file)).join() },
    recorded: false,
  };
  const own = ["scripts/dev", ":(glob)scripts/*.json"];
  // Side by side: waiting for another worktree's run of one group doesn't stop the other.
  const results = await Promise.allSettled([
    // They only run scripts of scripts/dev. (2: prints at the end, like the others)
    verify("the scripts' other tests", [others], () => fingerprint(own), 2),
    verify("the scripts' tests", checks, wide, 4),
  ]);
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  );
  if (errors.length) throw errors.length > 1 ? new AggregateError(errors) : errors[0];
}
