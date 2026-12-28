import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";
import { VectorTile } from "@mapbox/vector-tile";
import { fromVectorTileJs, GeoJSONWrapper } from "@maplibre/vt-pbf";
import { COARSER_TILE } from "@openwebmap/shared/coarser-tile";
import { PbfReader as Pbf } from "pbf";
import { tileIdToZxy, zxyToTileId } from "pmtiles";
import { expect, it } from "vitest";
import { SHIELD_TILE_LAYER } from "../src/map/basemap/shields.ts";

const script = join(import.meta.dirname, "build-shield-tiles.ts");

// One PMTiles v3 directory entry. A zero run points at another directory.
function directory(id: number, run: number, length: number) {
  const b: number[] = [];
  for (let n of [1, id, run, length, 1]) {
    while (n > 127) {
      b.push(128 | (n & 127));
      n >>>= 7;
    }
    b.push(n);
  }
  return gzipSync(Buffer.from(b));
}

/** A basemap of `count` tiles from `id` on that share one tile's bytes. */
function basemap(id: number, count: number, data: Buffer) {
  const leaf = directory(id, count, data.length);
  const root = directory(id, 0, leaf.length);
  const h = Buffer.alloc(127);
  h.write("PMTiles\x03");
  h.writeBigUInt64LE(127n, 8);
  h.writeBigUInt64LE(BigInt(root.length), 16);
  h.writeBigUInt64LE(BigInt(h.length + root.length), 40);
  h.writeBigUInt64LE(BigInt(h.length + root.length + leaf.length), 56);
  h[101] = 15;
  return Buffer.concat([h, root, leaf, data]);
}

it("writes every shield in a long shared tile run across worker batches", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-shields-"));
  const file = join(dir, "test.pmtiles");
  const out = join(dir, "result.mbtiles");
  const id = zxyToTileId(15, 17250, 11000);
  const count = 317;
  const roads = new GeoJSONWrapper([
    {
      type: 2,
      geometry: [
        [
          [100, 100],
          [200, 200],
        ],
      ],
      tags: { kind: "highway", kind_detail: "motorway", ref: "A 3", shield_text: "A3" },
    },
  ]);
  roads.name = "roads";
  const data = gzipSync(fromVectorTileJs({ layers: { roads } }));
  try {
    writeFileSync(file, basemap(id, count, data));
    const built = spawnSync(process.execPath, [script, file, out, "--threads=2"], {
      encoding: "utf8",
      timeout: 45_000,
    });
    expect(built.status, built.stderr).toBe(0);
    expect(built.stderr).toContain(`${count} tiles read`);
    const db = new DatabaseSync(out, { readOnly: true });
    try {
      // Only z15 produced a shield. A centre at the style's z6 would make the
      // converted archive fail pmtiles verify, even with correct tile data.
      const meta = Object.fromEntries(
        db
          .prepare("SELECT name, value FROM metadata")
          .all()
          .map(({ name, value }) => [name, value]),
      );
      expect(meta).toMatchObject({ minzoom: "15", maxzoom: "15", center: "0,0,15" });
      expect(JSON.parse(String(meta.json)).vector_layers[0]).toMatchObject({
        minzoom: 15,
        maxzoom: 15,
      });
      const tiles = db
        .prepare(
          "SELECT zoom_level AS z, tile_column AS x, tile_row AS y, tile_data AS data FROM tiles",
        )
        .all();
      const coords = new Set(
        tiles.map(({ z, x, y }) => `${z}/${x}/${2 ** Number(z) - Number(y) - 1}`),
      );
      expect(coords).toEqual(
        new Set(Array.from({ length: count }, (_, i) => tileIdToZxy(id + i).join("/"))),
      );
      const first = new VectorTile(new Pbf(gunzipSync(tiles[0]?.data as Uint8Array)));
      expect(first.layers[SHIELD_TILE_LAYER]?.feature(0).properties.text1).toBe("A3");
    } finally {
      db.close();
    }
    // The sample limit applies to addresses. Filtering by only the first
    // address would miss this box, which covers the middle of the run.
    const [z, x, y] = tileIdToZxy(id + 170);
    const lon = ((x + 0.5) / 2 ** z) * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z))) * 180) / Math.PI;
    const box = [lon - 0.0001, lat - 0.0001, lon + 0.0001, lat + 0.0001];
    for (const [option, expected] of [
      [`--bbox=${box.join(",")}`, 1],
      ["--sample=2", 2],
    ] as const) {
      execFileSync(process.execPath, [script, file, out, "--threads=1", option], {
        stdio: "pipe",
        timeout: 45_000,
      });
      const sample = new DatabaseSync(out, { readOnly: true });
      try {
        const rows = sample.prepare("SELECT tile_column, tile_row FROM tiles").all();
        expect(rows).toHaveLength(expected);
        if (expected === 1)
          expect(rows[0]).toMatchObject({ tile_column: x, tile_row: 2 ** z - y - 1 });
      } finally {
        sample.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

it("builds nothing for tiles that were left out of the basemap", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-shields-"));
  const file = join(dir, "test.pmtiles");
  const out = join(dir, "result.mbtiles");
  try {
    writeFileSync(file, basemap(zxyToTileId(15, 17250, 11000), 3, gzipSync(COARSER_TILE)));
    const built = spawnSync(process.execPath, [script, file, out, "--threads=1"], {
      encoding: "utf8",
      timeout: 45_000,
    });
    expect(built.status, built.stderr).toBe(0);
    expect(built.stderr).toContain("3 tiles read");
    const db = new DatabaseSync(out, { readOnly: true });
    try {
      expect(db.prepare("SELECT count(*) AS n FROM tiles").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
