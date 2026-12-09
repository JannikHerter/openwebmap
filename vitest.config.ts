import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "apps/*",
      "packages/*",
      // the shell scripts for development (scripts/dev), run against stubs. They start real
      // bash processes, sleeps and flocks: on a machine busy with other jobs (where `pnpm
      // check` runs, docs/development.md#shared-machine) one test takes several seconds
      {
        test: { name: "scripts", include: ["scripts/**/*.test.ts"], testTimeout: 60_000 },
      },
    ],
  },
});
