import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertOwnDevServer, devUrl } from "../dev-server.ts";
import { bundleKey, unbundled } from "../scripts/test-bundle.ts";

const stackVersion = fileURLToPath(
  new URL("../../../scripts/dev/stack-version.sh", import.meta.url),
);

/**
 * The dev server Playwright reuses must serve this checkout, not another worktree's. And the
 * Docker stack the tests ask may run old code: a notice then (stack-version.sh), no failure.
 */
export default async function globalSetup(): Promise<void> {
  if (!process.env.CI && process.platform === "linux" && !process.env.OWM_OWN_NETWORK) {
    console.warn(
      "Not started through `pnpm test:e2e`: the tests share the machine's network, where a " +
        "Docker container starting or stopping makes Chrome drop requests " +
        "(scripts/dev/own-network.sh).",
    );
  }
  if (!process.env.CI) {
    // stderr goes straight to the terminal; a hung docker doesn't hold up the tests
    spawnSync(stackVersion, ["--warn"], {
      stdio: ["ignore", "ignore", "inherit"],
      timeout: 30_000,
    });
  }
  if (!process.env.OWM_BASE_URL && process.env.OWM_E2E_PREVIEW !== "1")
    await assertOwnDevServer(devUrl, unbundled ? undefined : bundleKey);
}
