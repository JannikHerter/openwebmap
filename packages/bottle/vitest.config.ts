import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@openwebmap/bottle",
    include: ["test/**/*.test.ts"],
    // every service gets a JavaScript world of its own (sim/process.ts)
    pool: "forks",
    execArgv: ["--experimental-vm-modules", "--disable-warning=ExperimentalWarning"],
    // bundles the services and lives through hours: seconds here, more on a busy machine
    testTimeout: 180_000,
  },
});
