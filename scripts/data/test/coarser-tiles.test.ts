// What stands for a tile that was left out: the converter writes it (Rust), the apps read it, and
// the web app serves it as the sign that it does (the data scripts ask: regions.sh, swap-staged.sh).
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { COARSER_TILE } from "../../../packages/shared/src/coarser-tile.ts";

const read = (path: string) => readFileSync(join(import.meta.dirname, "../../..", path), "utf8");

it("is the same mark everywhere", () => {
  const mark = new TextDecoder().decode(COARSER_TILE);
  const rust = read("apps/tiles/src/leave_out.rs");
  expect(rust).toContain(`COARSER_TILE: &[u8] = b"${mark}"`);
  expect(read("apps/web/public/coarser-tile.txt")).toBe(mark);
  expect(read("scripts/data/regions.sh")).toContain(`!= ${mark} ]]`);
  expect(read("scripts/data/swap-staged.sh")).toContain(`!= ${mark} ]]`);
  // and the archives that have it say so under one name
  const key = /KEY: &str = "([^"]+)"/.exec(rust)?.[1] ?? "none";
  for (const file of ["scripts/data/swap-staged.sh", "scripts/data/download-terrain.sh"])
    expect(read(file)).toContain(`"${key}"`);
});

it("asks for a shields' builder that knows it, before the basemap is downloaded", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-builder-"));
  mkdirSync(join(dir, "bin"));
  // a serve host: no Node, but Docker
  for (const [name, body] of Object.entries({ node: "exit 1", docker: "exit 0", pmtiles: "" })) {
    writeFileSync(join(dir, "bin", name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, "bin", name), 0o755);
  }
  const check = (bundle: string, COARSE_OUTSIDE: string) => {
    writeFileSync(join(dir, "bundle.mjs"), bundle);
    return spawnSync(
      "bash",
      [join(import.meta.dirname, "../../..", "scripts/data/build-shields.sh"), "--check"],
      {
        encoding: "utf8",
        env: {
          PATH: `${dir}/bin:${process.env.PATH}`,
          OWM_DATA: dir,
          SHIELDS_BUNDLE: join(dir, "bundle.mjs"),
          COARSE_OUTSIDE,
        },
      },
    );
  };
  try {
    expect(check("old", "").status).toBe(0);
    const old = check("old", "10:1,2,3,4");
    expect(old.status).toBe(1);
    expect(old.stderr).toContain("too old for a basemap with tiles left out");
    expect(check('encode("owm:coarser")', "10:1,2,3,4").status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
