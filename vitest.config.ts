import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/**
 * The web app's tests share worker processes, but Vitest starts a new one whenever the next file
 * has another environment. So its app tests come first, then the others.
 */
class AppTestsFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const order = await super.sort(files);
    const isApp = (file: TestSpecification) => file.moduleId.endsWith(".app.test.ts");
    return [...order.filter(isApp), ...order.filter((file) => !isApp(file))];
  }
}

// `pnpm check` runs the test files of scripts/ one by one, some together (scripts/dev/check.ts):
// without the other projects' configs and the search for test files, they depend on little else.
const only = process.env.OWM_SCRIPT_TEST?.split(",");

export default defineConfig({
  test: {
    // (it would replace Vitest's own for --sequence.shuffle)
    sequence: process.argv.join().includes("shuffle") ? {} : { sequencer: AppTestsFirst },
    projects: [
      ...(only ? [] : ["apps/*", "packages/*"]),
      // the shell scripts for development (scripts/dev), run against stubs. They run real
      // processes, which a busy machine (other worktrees' builds) slows down a lot: room for
      // that (a test that hangs still fails, after a minute)
      {
        test: {
          name: "scripts",
          include: only ?? ["scripts/**/*.test.ts"],
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
