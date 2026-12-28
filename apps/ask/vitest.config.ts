import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // whole classes of sentences against long word lists: seconds on a machine that other
    // worktrees' builds keep busy (a test that hangs still fails, after a minute)
    testTimeout: 60_000,
  },
});
