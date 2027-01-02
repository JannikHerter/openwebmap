import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  collectLicenses,
  formatLicenses,
  packageDirOf,
  readmeLicense,
} from "./third-party-licenses.ts";

const require = createRequire(import.meta.url);
/** A file of an installed package, as the bundler names it (resolved through pnpm's links). */
const fileOf = (name: string, file: string) =>
  join(realpathSync(dirname(require.resolve(`${name}/package.json`))), file);
const MAPLIBRE = fileOf("maplibre-gl", "dist/maplibre-gl.mjs");

describe("third-party licences", () => {
  it("finds the package of a bundled module, not the app's own code", () => {
    const file = MAPLIBRE;
    expect(packageDirOf(file)).toBe(dirname(dirname(file)));
    expect(packageDirOf(`${file}?inline`)).toBe(dirname(dirname(file)));
    expect(packageDirOf("\0vite/preload-helper.js")).toBeUndefined();
    expect(packageDirOf(join(import.meta.dirname, "src/main.tsx"))).toBeUndefined();
  });

  // Reading MapLibre's whole dependency tree from disk can take over 5 s on a busy machine.
  it("brings the licences of a prebuilt library's inlined dependencies along", () => {
    const packages = collectLicenses([MAPLIBRE]);
    const names = packages.map((p) => p.name);
    expect(names).toContain("maplibre-gl");
    // maplibre-gl.mjs has these inlined
    expect(names).toEqual(expect.arrayContaining(["earcut", "kdbush", "pbf", "gl-matrix"]));
    expect(names.some((n) => n.startsWith("@types/"))).toBe(false);
    const maplibre = packages.find((p) => p.name === "maplibre-gl");
    expect(maplibre?.license).toBe("BSD-3-Clause");
    expect(maplibre?.texts.join()).toContain("Copyright (c) 2023, MapLibre contributors");
    // murmurhash-js, which maplibre-gl has inlined, has no LICENSE file
    const murmur = packages.find((p) => p.name === "murmurhash-js");
    expect(murmur?.texts.join()).toContain("Copyright (c) 2011 Gary Court");
  }, 60_000);

  it("lists code ported into the app's own source", () => {
    const [olc] = collectLicenses([join(import.meta.dirname, "src/search/plusCode.ts")]);
    expect(olc?.license).toBe("Apache-2.0");
    expect(olc?.texts.join()).toContain("Copyright 2014 Google Inc.");
    expect(olc?.texts.join()).toContain("Apache License");
    const names = join(import.meta.dirname, "../../packages/shared/src/place-kinds.json");
    expect(collectLicenses([names])[0]?.texts.join()).toContain("Copyright (c) iD Contributors");
    expect(collectLicenses([join(import.meta.dirname, "src/main.tsx")])).toEqual([]);
  });

  it("lists each package once, in its own section with its notices", () => {
    const react = fileOf("react", "index.js");
    const text = formatLicenses(collectLicenses([react, react]));
    expect(text.match(/^react \d+\.\d+\.\d+$/gm)).toHaveLength(1);
    expect(text).toContain("Licence: MIT");
    expect(text).toContain("Copyright (c) Meta Platforms, Inc. and affiliates.");
  });

  it("extracts the licence section from a README", () => {
    const readme =
      "# lib\n\nUse it.\n\n## License (MIT)\n\nCopyright (c) 2011 Someone\n\nPermission …\n\n### Details\n\nmore\n\n## Changes\n\nnone";
    expect(readmeLicense(readme)).toBe(
      "## License (MIT)\n\nCopyright (c) 2011 Someone\n\nPermission …\n\n### Details\n\nmore",
    );
    expect(readmeLicense("# lib\n\nno licence here")).toBeUndefined();
  });

  // Reading the licences of opening_hours and its dependencies can also take over 5 s.
  it("adds a notice that is only in a source comment", () => {
    const oh = fileOf("opening_hours", "build/opening_hours.esm.mjs");
    const texts = collectLicenses([oh])
      .find((p) => p.name === "opening_hours")
      ?.texts.join();
    expect(texts).toContain("GNU LESSER GENERAL PUBLIC LICENSE");
    expect(texts).toContain("© 2012 Dmitry Marakasov");
  }, 60_000);
});
