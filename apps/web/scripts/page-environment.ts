import type { Environment } from "vitest/runtime";

/**
 * The app tests' environment (`// @vitest-environment page`): their code is transformed for the
 * browser, and their workers run no other tests. Vitest sets an environment up once per worker,
 * so the page itself, a new one for each file, comes from vitest-setup.ts.
 */
export default {
  name: "page",
  viteEnvironment: "client",
  setup: () => ({ teardown() {} }),
} satisfies Environment;
