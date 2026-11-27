// Loads the trimmed real GBFS samples in test/fixtures/gbfs/<feed>/<file>.json.

import { readdirSync, readFileSync } from "node:fs";
import { applyFile, isFeedFile } from "../src/gbfs/parse.ts";
import { buildSystem, type GbfsSystem } from "../src/gbfs/store.ts";
import type { ParsedFeed } from "../src/gbfs/types.ts";

export const FIXTURES = new URL("./fixtures/gbfs/", import.meta.url).pathname;

export const FIXTURE_FEEDS = ["callabike", "dottstuttgart", "donkeykiel2", "esel", "nextbikele"];

export function fixture(feed: string, file: string): unknown {
  return JSON.parse(readFileSync(`${FIXTURES}${feed}/${file}.json`, "utf8"));
}

export function fixtureText(feed: string, file: string): string {
  return readFileSync(`${FIXTURES}${feed}/${file}.json`, "utf8");
}

export function parsedFixture(feed: string, fetchedAt = Date.now()): ParsedFeed {
  let p: ParsedFeed = {};
  for (const f of readdirSync(`${FIXTURES}${feed}`)) {
    const name = f.replace(/\.json$/, "");
    if (isFeedFile(name)) p = applyFile(p, name, fixture(feed, name), fetchedAt).feed;
  }
  return p;
}

export function fixtureSystem(feed: string, fetchedAt = Date.now()): GbfsSystem {
  return buildSystem(feed, parsedFixture(feed, fetchedAt));
}
