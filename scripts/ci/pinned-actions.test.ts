// Every action in our workflows is named by commit (docs/development.md#pinned-actions).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/** The actions of a workflow that a moved tag could change, or that don't say their version. */
function unpinned(workflow: string): string[] {
  return [...workflow.matchAll(/^[ \t]*(?:-[ \t]+)?uses:[ \t]*(.+)$/gm)]
    .map(([, action = ""]) => action.trim())
    .filter(
      (action) =>
        // (our own: from this repository)
        !/^(\.\/|JannikHerter\/openwebmap\/)/.test(action) &&
        !/^[\w./-]+@[0-9a-f]{40} # v\d\S*$/.test(action),
    );
}

it("tells a commit with its version from a tag, a branch and a bare commit", () => {
  const commit = "3d3c42e5aac5ba805825da76410c181273ba90b1";
  expect(
    unpinned(`
      # uses: actions/checkout@v1
      - uses: ./.github/workflows/experiment-slots.yml
      - uses: actions/checkout@${commit} # v7.0.1
      - uses: actions/checkout@v7
      - name: With a name
        uses: gradle/actions/setup-gradle@main
      - uses: actions/checkout@${commit}
    `),
  ).toEqual([
    "actions/checkout@v7",
    "gradle/actions/setup-gradle@main",
    `actions/checkout@${commit}`,
  ]);
});

it("every workflow names its actions by commit", () => {
  const folder = join(import.meta.dirname, "../../.github");
  // (and the steps that several workflows share, in .github/actions)
  const found = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".yml"))
    .flatMap((name) =>
      unpinned(readFileSync(join(folder, name), "utf8")).map((action) => `${name}: ${action}`),
    );
  expect(
    found,
    "write `uses: <action>@<commit> # v<version>` (docs/development.md#pinned-actions)",
  ).toEqual([]);
});
