import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { cacheDir, cached, fingerprint } from "./cache.ts";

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
  // their workspace (e.g. the web style export and places' map palette).
  const common = ["packages", "scripts", "infra"];
  const checks = join(cacheDir(), "checks");
  const extra: Record<string, string[]> = {
    "apps/web": ["apps/android/app/src/main/assets/style", "apps/places/src"],
    "apps/places": ["apps/web/src/map/basemap/palette.ts"],
  };
  for (const dir of ["packages", "apps"]) {
    for (const entry of readdirSync(dir)) {
      const workspace = join(dir, entry);
      const manifest = join(workspace, "package.json");
      if (!existsSync(manifest)) continue;
      const { name, scripts } = JSON.parse(readFileSync(manifest, "utf8"));
      const inputs = [...common, workspace, ...(extra[workspace] ?? [])];
      console.log("Checking", workspace);
      cached(
        join(checks, workspace),
        () => fingerprint(inputs),
        () => {
          if (scripts?.typecheck) run("pnpm", "--filter", name, "typecheck");
          run("vitest", "run", "--project", name);
        },
      );
    }
  }
  // The script tests run on fixtures. Include the real files they compare
  // (licence dates and Wikipedia summaries) and the installed PMTiles tool.
  const inputs = [
    ...common,
    "apps/web/public",
    "apps/places/src/sources.ts",
    "apps/android/app/src/main/res",
    "apps/android/scripts/compare-performance.ts",
    "apps/android/scripts/light-avd.sh",
  ];
  cached(
    join(checks, "scripts"),
    () => {
      const tool = statSync("data/bin/pmtiles", { throwIfNoEntry: false });
      return createHash("sha256")
        .update(fingerprint(inputs))
        .update(JSON.stringify([tool?.ino, tool?.mtimeMs, tool?.mode]))
        .digest("hex");
    },
    () => run("vitest", "run", "--project", "scripts"),
  );
}
