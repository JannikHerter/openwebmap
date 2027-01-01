import { expect, it } from "vitest";
import { webChecks } from "./web-checks.ts";

it("can leave out the web project and bundle for independent changes", () => {
  expect(
    webChecks([
      "apps/traffic/src/main.ts",
      "apps/transit/test/trips.test.ts",
      "apps/geocoder/src/main.rs",
      "engine/tools/search-pack/src/build.rs",
      "apps/android/app/src/main/java/org/openwebmap/app/Nav.kt",
      "apps/android/app/src/test/java/org/openwebmap/app/AppFlowTest.kt",
      "docs/development.md",
    ]),
  ).toEqual({ tests: false, build: false });
});

it.each([
  "apps/places/src/reviews.ts",
  "apps/places/test/mangrove-stand-in.ts",
  "apps/android/app/src/main/assets/style/light.json",
  "apps/android/app/src/test/resources/fixtures/transit/updates.json",
])("keeps web tests that read %s", (path) => {
  expect(webChecks([path, "apps/traffic/test/feeds.test.ts"])).toEqual({
    tests: true,
    build: false,
  });
});

it.each([
  "apps/web/src/App.tsx",
  "apps/transit/package.json",
  "apps/android/app/build.gradle.kts",
  "apps/tiles/keep.json",
  "engine/crates/owm-search/testdata/text-vectors.json",
  "engine/crates/owm-search/src/search.rs",
  "engine/crates/owm-core/src/hours/mod.rs",
  "engine/crates/owm-route/src/route.rs",
  "engine/crates/owm-graph/src/lib.rs",
  "engine/crates/owm-store/src/pack.rs",
  "engine/crates/owm-ffi/Cargo.toml",
  "engine/Cargo.lock",
  "packages/shared/src/region.ts",
  "infra/caddy/Caddyfile",
  "scripts/data/regions.sh",
  ".github/workflows/ci.yml",
  "pnpm-lock.yaml",
  "new-folder/unknown",
])("keeps both checks if a mixed change includes %s", (path) => {
  expect(webChecks(["apps/traffic/src/main.ts", path])).toEqual({ tests: true, build: true });
});
