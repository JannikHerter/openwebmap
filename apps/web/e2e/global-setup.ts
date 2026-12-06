import { assertOwnDevServer, devUrl } from "../dev-server.ts";

/** The dev server Playwright reuses must serve this checkout, not another worktree's. */
export default async function globalSetup(): Promise<void> {
  await assertOwnDevServer(devUrl, true);
}
