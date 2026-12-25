// What stands for a tile that was left out: the converter writes it (Rust), the apps read it, and
// the web app serves it as the sign that it does (the data scripts ask: regions.sh, swap-staged.sh).
import { readFileSync } from "node:fs";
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
