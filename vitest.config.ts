import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "apps/*",
      "packages/*",
      // the shell scripts for development (scripts/dev), run against stubs. They run real
      // processes, which a busy machine (other worktrees' builds) slows down a lot: room for
      // that (a test that hangs still fails, after a minute)
      {
        test: {
          name: "scripts",
          include: ["scripts/**/*.test.ts"],
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
