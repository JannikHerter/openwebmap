import { fingerprint } from "../../../scripts/dev/cache.ts";

export const unbundled =
  process.env.OWM_E2E_DEV === "1" ||
  process.env.OWM_CACHE === "0" ||
  !!process.env.OWM_TILES ||
  process.platform !== "linux";

/** Everything the bundle can depend on: not the tests, so that editing one needs no new build. */
export function bundleKey() {
  return fingerprint([
    "apps/web",
    "packages/shared",
    ":(exclude)apps/web/e2e/*.e2e.ts",
    ":(exclude)apps/web/e2e/fixtures.ts",
    ":(exclude)*.test.ts",
    ":(exclude)*.test.tsx",
  ]);
}
