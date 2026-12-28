import { describe, expect, it } from "vitest";
import { unzipFile } from "../src/zip.ts";

/** Python's zipfile: "umleitungen.geojson" stored, "sperrungen.geojson" deflated. */
const ZIP = Buffer.from(
  "UEsDBBQAAAAAAAAAIQAfKKpnAgAAAAIAAAATAAAAdW1sZWl0dW5nZW4uZ2VvanNvbm5vUEsDBBQAAAAIAAAAIQB43zCuEgAAAAQBAAASAAAAc3BlcnJ1bmdlbi5nZW9qc29uC8vPySkuSC0qKs1LVwgbmRwAUEsBAhQDFAAAAAAAAAAhAB8oqmcCAAAAAgAAABMAAAAAAAAAAAAAAIABAAAAAHVtbGVpdHVuZ2VuLmdlb2pzb25QSwECFAMUAAAACAAAACEAeN8wrhIAAAAEAQAAEgAAAAAAAAAAAAAAgAEzAAAAc3BlcnJ1bmdlbi5nZW9qc29uUEsFBgAAAAACAAIAgQAAAHUAAAAAAA==",
  "base64",
);

describe("unzipFile", () => {
  it("reads stored and deflated files by name", () => {
    expect(unzipFile(ZIP, /^umleitungen/).toString()).toBe("no");
    expect(unzipFile(ZIP, /^sperrungen/).toString()).toBe("Vollsperrung ".repeat(20));
  });

  it("fails on a missing file and on something else than an archive", () => {
    expect(() => unzipFile(ZIP, /^baustellen/)).toThrow("in the ZIP archive");
    expect(() => unzipFile(Buffer.from("<html>Wartungsarbeiten</html>"), /./)).toThrow(
      "not a ZIP archive",
    );
  });
});
