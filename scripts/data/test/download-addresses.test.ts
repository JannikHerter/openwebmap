// scripts/data/download-addresses.sh: which file of a register's zip it converts, and what a
// register that fails does to the run. Runs the real script (unzip, the converter) against a
// stub curl that serves zips written here for Berlin and Austria.
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, zstdDecompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../download-addresses.sh");

/** A zip of one uncompressed file, as `unzip` reads it. */
function zip(name: string, text: string): Buffer {
  const file = Buffer.from(name);
  const data = Buffer.from(text);
  const sizes = Buffer.alloc(12);
  sizes.writeUInt32LE(crc32(data), 0);
  sizes.writeUInt32LE(data.length, 4);
  sizes.writeUInt32LE(data.length, 8);
  // version 2.0, no flags, stored, no time, date 2026-01-01
  const common = Buffer.from([20, 0, 0, 0, 0, 0, 0, 0, 0x21, 0x5c]);
  const nameLength = Buffer.alloc(4);
  nameLength.writeUInt16LE(file.length, 0);
  const local = Buffer.concat([Buffer.from("PK\x03\x04"), common, sizes, nameLength, file, data]);
  const central = Buffer.concat([
    Buffer.from("PK\x01\x02"),
    Buffer.from([20, 0]),
    common,
    sizes,
    nameLength,
    Buffer.alloc(14), // no comment, disk 0, no attributes; the local header is at offset 0
    file,
  ]);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}

/** Hauskoordinaten lines in Berlin's layout (hand-written: one made-up street, n houses). */
const houses = (n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `;DEBE00TEST${i};A;11;Berlin;0;;00;;002;Friedrichshain-Kreuzberg;0201;Friedrichshain;10633;Teststraße;${i + 1};;33;392931.938;5820647.869;10249;;;;;2026-10-01`,
  ).join("\n");

let root = "";
const jsonl = () => join(root, "addresses/jsonl/de-be.jsonl");
const lines = (path: string) => readFileSync(path, "utf8").trimEnd().split("\n").length;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-addresses-"));
  mkdirSync(join(root, "bin"));
  // curl … -o <file> <url>: the zip the test put in served/, or 404
  writeFileSync(
    join(root, "bin/curl"),
    `#!/bin/bash
out=""; while [[ $# -gt 1 ]]; do [[ $1 == -o ]] && { out=$2; shift; }; shift; done
[[ -n $out && -f "${root}/served/$(basename "$1")" ]] || exit 22
cp "${root}/served/$(basename "$1")" "$out"
`,
  );
  chmodSync(join(root, "bin/curl"), 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Berlin's portal serves this zip. */
function serve(member: string, text: string) {
  mkdirSync(join(root, "served"), { recursive: true });
  writeFileSync(join(root, "served/HKO_EPSG25833.zip"), zip(member, text));
}

const BEV_ZIP = "Adresse_Relationale_Tabellen_Stichtagsdaten.zip";
const BEV_LABEL = "Aktualitätsstand (Stichtag) der enthaltenen Daten:";

/** BEV's Latin-1 metadata and enough synthetic addresses to pass the conversion threshold. */
function serveBev(...records: string[]) {
  mkdirSync(join(root, "served"), { recursive: true });
  const files = {
    "Aktualitaetsstand.txt": Buffer.from(
      ["", "", "Produkt: Adresse Relationale Tabellen - Stichtagsdaten", "", ...records, ""].join(
        "\r\n",
      ),
      "latin1",
    ),
    "STRASSE.csv": "SKZ;STRASSENNAME\n1;Testgasse\n",
    "GEMEINDE.csv": "GKZ;GEMEINDENAME\n1;Eisenstadt\n",
    "ORTSCHAFT.csv": "GKZ;OKZ;ORTSNAME\n1;1;Eisenstadt\n",
    "ADRESSE.csv": [
      "GKZ;OKZ;SKZ;HNR_ADR_ZUSAMMEN;RW;HW;EPSG",
      ...Array.from({ length: 1000 }, (_, i) => `1;1;1;${i + 1};12761;300090;31256`),
    ].join("\n"),
  };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(root, name), data);
  execFileSync(
    "python3",
    ["-I", "-m", "zipfile", "-c", `served/${BEV_ZIP}`, ...Object.keys(files)],
    {
      cwd: root,
    },
  );
}

function download(
  env: Record<string, string> = {},
  sources = "de-be",
): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(
      "bash",
      [SCRIPT, ...sources.split(" ").filter(Boolean)],
      {
        env: {
          PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
          ADDRESSES_DIR: join(root, "addresses"),
          ADDRESSES_RETRY_WAIT_S: "0",
          ...env,
        },
        timeout: 60_000,
      },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

describe("download-addresses.sh", { timeout: 30_000 }, () => {
  it("converts Berlin's file from the folder its zip has had since 2026-12-09", async () => {
    serve("HKO_EPSG25833/adressen-be.txt", houses(1200));
    const r = await download();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("de-be: 1200 addresses");
    expect(lines(jsonl())).toBe(1200);
  });

  it("converts a top-level file and keeps the first row for each normalized address", async () => {
    const first = houses(1).replace(";1;;33;", ";1;A;33;");
    const moved = first.replace(";1;A;", ";1;a;").replace("392931.938", "392631.938");
    const distinct = [
      moved.replace("Teststraße", "Testweg"),
      moved.replace(";Friedrichshain;", ";Kreuzberg;"),
      moved.replace(";10249;", ";10243;"),
    ];
    serve("adressen-be.txt", [first, houses(1200), moved, ...distinct, moved].join("\n"));
    const r = await download();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("1204 addresses, 2 duplicates");
    const rows = readFileSync(jsonl(), "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rows).toHaveLength(1204);
    expect(rows[0].lon).toBe(rows[1].lon);
    expect(rows[0].lon).not.toBe(rows.at(-1).lon);
    expect(rows.slice(-3)).toMatchObject([
      { s: { default: "Testweg" } },
      { loc: "Kreuzberg" },
      { pc: "10243" },
    ]);
  });

  it("fails when a register has no conversion, and says what the zip holds", async () => {
    serve("HKO_EPSG25833/addresses.txt", houses(1200));
    const r = await download();
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("the zip holds: HKO_EPSG25833/addresses.txt");
    expect(r.out).toContain("ERROR: no conversion of: de-be");
    expect(existsSync(jsonl())).toBe(false);
    // not kept, so the next run downloads it again
    expect(existsSync(join(root, "addresses/raw/de-be/HKO_EPSG25833.zip"))).toBe(false);
  });

  it("fails when the download fails and there is no previous conversion", async () => {
    const r = await download();
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("ERROR: no conversion of: de-be");
  });

  it("tries a register that failed again after the others", async () => {
    serve("HKO_EPSG25833/adressen-be.txt", houses(1200));
    // the portal answers again after the wait
    writeFileSync(
      join(root, "bin/sleep"),
      `#!/bin/bash\necho "waited $1"\nmv "${root}/down" "${root}/served"\n`,
    );
    chmodSync(join(root, "bin/sleep"), 0o755);
    renameSync(join(root, "served"), join(root, "down"));
    const r = await download({ ADDRESSES_RETRY_WAIT_S: "300" });
    expect(r.code, r.out).toBe(0);
    expect(r.out.match(/waited 300/g)).toHaveLength(1);
    expect(r.out).not.toContain("WARNING: failed");
    expect(lines(jsonl())).toBe(1200);
  });

  it("tries as many rounds as ADDRESSES_ROUNDS says, three if it doesn't", async () => {
    writeFileSync(join(root, "bin/sleep"), "#!/bin/bash\necho waited\n");
    chmodSync(join(root, "bin/sleep"), 0o755);
    const waits = async (env: Record<string, string>) =>
      (await download(env)).out.match(/^waited$/gm)?.length ?? 0;
    expect(await waits({})).toBe(2);
    expect(await waits({ ADDRESSES_ROUNDS: "2" })).toBe(1);
    expect(await waits({ ADDRESSES_ROUNDS: "1" })).toBe(0);
  });

  it("goes on without the register with ADDRESSES_ALLOW_MISSING=1", async () => {
    const output = join(root, "output");
    const env = { ADDRESSES_ALLOW_MISSING: "1", GITHUB_OUTPUT: output };
    const r = await download(env, "be-wal de-be");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("WARNING: no conversion of: be-wal de-be");
    expect(existsSync(jsonl())).toBe(false);
    // region-data.yml's next job asks for these on another runner, for none if all are there
    expect(readFileSync(output, "utf8")).toBe("missing=be-wal de-be\n");
    rmSync(output);
    serve("adressen-be.txt", houses(1200));
    expect((await download(env)).code).toBe(0);
    expect(existsSync(output)).toBe(false);
  });

  it("fails for a source it doesn't know", async () => {
    const r = await download({}, "de-berlin");
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("ERROR: no such source: de-berlin");
  });

  it("has nothing to do for countries without a register", async () => {
    const r = await download({ REGION_COUNTRIES: "tr" }, "");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("no address register for: tr");
  });

  it("keeps the previous conversion of a register that fails", async () => {
    serve("adressen-be.txt", houses(1200));
    expect((await download()).code).toBe(0);
    // a month later the portal serves a file that converts to too little
    serve("adressen-be.txt", houses(5));
    const r = await download({ FORCE: "1" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("only 5 addresses converted");
    expect(r.out).toContain("WARNING: de-be failed, its previous conversion stays in use");
    expect(lines(jsonl())).toBe(1200);
  });
});

// Overture's countries: the real SQL and converter on a handful of made-up rows
const DUCKDB = resolve(import.meta.dirname, "../../../data/bin/duckdb");
describe.skipIf(!existsSync(DUCKDB))("Overture's addresses", { timeout: 60_000 }, () => {
  const out = () => join(root, "addresses/jsonl/ov-hr.jsonl.zst");
  const rows = () =>
    zstdDecompressSync(readFileSync(out()))
      .toString()
      .trimEnd()
      .split("\n")
      .map((l) => JSON.parse(l));
  /** A parquet file in the theme's layout: n houses in Croatia, one each in Italy and overseas. */
  function release(n: number): Record<string, string> {
    mkdirSync(join(root, "addresses/bin"), { recursive: true });
    if (!existsSync(join(root, "addresses/bin/duckdb")))
      symlinkSync(DUCKDB, join(root, "addresses/bin/duckdb"));
    const file = join(root, "addresses.parquet");
    execFileSync(DUCKDB, ["-no-agent", "-bail"], {
      input: `COPY (
        SELECT c AS country, 'Kolodvorska' AS street, num AS number, NULL::VARCHAR AS unit,
          '10000' AS postcode, NULL::VARCHAR AS postal_city,
          [{'value': 'Grad Zagreb'}, {'value': 'Zagreb'}] AS address_levels,
          {'xmin': lon, 'xmax': lon, 'ymin': 45.8, 'ymax': 45.8} AS bbox
        FROM (SELECT 'HR' AS c, (${n} - i)::VARCHAR AS num, 15.9 + i / 10000 AS lon FROM range(${n}) t(i)
          UNION ALL SELECT 'HR', '9999', -61.5 UNION ALL SELECT 'IT', '9998', 15.9)
      ) TO '${file}' (FORMAT parquet);`,
    });
    return { OVERTURE_ADDRESSES: file };
  }

  it("converts one country's rows, sorted by street", async () => {
    const r = await download(release(1200), "ov-hr");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("ov-hr: 1200 addresses");
    expect(rows()).toHaveLength(1200);
    expect(rows()[0]).toMatchObject({ c: "hr", s: { default: "Kolodvorska" }, src: "ov-hr" });
    // the same release and converter: nothing to do, without asking for the files
    const again = await download({ OVERTURE_ADDRESSES: "/none" }, "ov-hr");
    expect(again.out).toContain("ov-hr: conversion up to date");
    // a build of some countries (region-data.yml) keeps their registers
    const some = await download({ OVERTURE_ADDRESSES: "/none", REGION_COUNTRIES: "hr" }, "ov-hr");
    expect(some.code, some.out).toBe(0);
    expect(some.out).toContain("ov-hr: conversion up to date");
  });

  /** 1,200 houses each in Uder (Thüringen) and in Berlin (or a town of another state). */
  function germany(state = "BE"): Record<string, string> {
    release(1);
    const file = join(root, "de.parquet");
    execFileSync(DUCKDB, ["-no-agent", "-bail"], {
      input: `COPY (
        SELECT 'DE' AS country, CASE WHEN i % 4 < 2 THEN 'Dorfstr.' ELSE 'Bergstr.' END AS street,
          (i // 4 + 1)::VARCHAR AS number,
          NULL::VARCHAR AS unit, NULL::VARCHAR AS postcode, NULL::VARCHAR AS postal_city,
          CASE WHEN i % 2 = 1 THEN [{'value': 'TH'}, {'value': 'Uder'}]
            ELSE [{'value': '${state}'}, {'value': 'Berlin'}] END AS address_levels,
          {'xmin': 10 + i / 10000, 'xmax': 10.0, 'ymin': 51.3, 'ymax': 51.3} AS bbox
        FROM range(2400) t(i)
      ) TO '${file}' (FORMAT parquet);`,
    });
    return { OVERTURE_ADDRESSES: file };
  }

  it("takes only the German states whose registers we don't read ourselves", async () => {
    const r = await download(germany(), "ov-de");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("ov-de: 1200 addresses");
  });

  function luxembourg() {
    const overture = release(1);
    execFileSync(DUCKDB, ["-no-agent", "-bail"], {
      input: `COPY (
        SELECT 'LU' AS country, 'Rue du Test' AS street, (i+1)::VARCHAR AS number,
          NULL::VARCHAR AS unit, '4832' AS postcode, NULL::VARCHAR AS postal_city,
          [{'value': 'Rodange'}] AS address_levels,
          {'xmin': 5.81, 'ymin': 49.54 + i / 100000} AS bbox
        FROM range(1200) t(i)
      ) TO '${overture.OVERTURE_ADDRESSES}' (FORMAT parquet);`,
    });
    return { ...overture, REGION_COUNTRIES: "lu" };
  }

  it("doesn't hide a change to the Luxembourg dataset behind a copy", async () => {
    mkdirSync(join(root, "served"));
    writeFileSync(join(root, "served/adresses-georeferencees-bd-adresses"), '{"resources":[]}');
    const changed = await download(luxembourg(), "");
    expect(changed.code, changed.out).toBe(1);
    expect(changed.out).toContain("no addresses.csv in dataset metadata");
  });

  it("uses the Luxembourg copy after lookup timeouts, then replaces it when the portal answers", async () => {
    const output = join(root, "output");
    const env = { ...luxembourg(), GITHUB_OUTPUT: output };
    const path = join(root, "addresses/jsonl/lu.jsonl");
    const first = () => JSON.parse(readFileSync(path, "utf8").split("\n")[0] ?? "");
    const curl = join(root, "bin/curl");
    const serveFiles = readFileSync(curl, "utf8");
    writeFileSync(curl, "#!/bin/bash\necho 000\nexit 28\n");
    const missing = await download({ ...env, OVERTURE_ADDRESSES: "/none" }, "");
    expect(missing.code, missing.out).toBe(1);
    expect(readFileSync(output, "utf8")).toBe("missing=lu\n");
    rmSync(output);
    const r = await download(env, "");
    expect(r.code, r.out).toBe(0);
    expect(r.out.match(/dataset lookup failed/g)).toHaveLength(3);
    expect(r.out).not.toContain("SyntaxError");
    expect(r.out).toContain("copy of the register is used instead: lu");
    expect(readFileSync(output, "utf8")).toBe("copies=lu\n");
    expect(lines(path)).toBe(1200);
    expect(first()).toMatchObject({
      src: "ov-lu",
      c: "lu",
      city: { default: "Rodange" },
      pc: "4832",
    });
    expect(existsSync(join(root, "addresses/jsonl/ov-lu.jsonl.zst"))).toBe(false);

    writeFileSync(curl, serveFiles);
    mkdirSync(join(root, "served"));
    const dataset = join(root, "served/adresses-georeferencees-bd-adresses");
    writeFileSync(
      dataset,
      JSON.stringify({
        resources: [
          { format: "csv", title: "addresses.csv", url: "https://example.org/addresses.csv" },
        ],
      }),
    );
    writeFileSync(
      join(root, "served/addresses.csv"),
      [
        "rue;numero;localite;code_postal;lat_wgs84;lon_wgs84;commune",
        ...Array.from(
          { length: 1100 },
          (_, i) => `Rue du Test;${i + 1};Rodange;4832;49.54;5.81;Pétange`,
        ),
      ].join("\n"),
    );
    const later = await download(env, "");
    expect(later.code, later.out).toBe(0);
    expect(lines(path)).toBe(1100);
    expect(first()).toMatchObject({ src: "lu", loc: "Pétange" });
  });

  it("takes a German state's register from Overture when its portal doesn't answer", async () => {
    const overture = germany();
    const r = await download({ ...overture, GITHUB_ACTIONS: "true" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/^::warning::WARNING: can't be downloaded/m);
    expect(r.out).toContain("Overture's copy of the register is used instead: de-be");
    const from = () => JSON.parse(readFileSync(jsonl(), "utf8").split("\n")[0] ?? "");
    expect(lines(jsonl())).toBe(1200);
    expect(from()).toMatchObject({ c: "de", s: { default: "Bergstraße" }, src: "ov-de" });
    // still no answer: the copy is up to date, then it follows a newer converter or release
    const again = await download(overture);
    expect(again.out).toContain("ov-de-be: conversion up to date");
    writeFileSync(join(root, "addresses/raw/ov-de-be/release"), "2026-01-01.0\n");
    expect((await download(overture)).out).toContain("ov-de-be: 1200 addresses");
    // and stays when Overture can't be read either
    const none = await download({ OVERTURE_ADDRESSES: "/none", FORCE: "1" });
    expect(none.code, none.out).toBe(0);
    expect(none.out).toContain("WARNING: failed: de-be");
    expect(lines(jsonl())).toBe(1200);
    // the portal answers again: its own file takes the copy's place
    serve("HKO_EPSG25833/adressen-be.txt", houses(1300));
    const later = await download(overture);
    expect(later.code, later.out).toBe(0);
    expect(lines(jsonl())).toBe(1300);
    expect(from()).toMatchObject({ s: { default: "Teststraße" }, src: "de-be" });
  });

  // Each response runs the whole conversion. Give it its own fixture and timeout.
  it.each([
    ["de-be", "000", "copies=de-be\n"],
    ["de-be", "503", "copies=de-be\n"],
    ["de-be", "408", "copies=de-be\n"], // request timeout
    ["de-be", "403", ""],
    ["de-nw", "000", ""], // this portal never answers GitHub
  ])(
    "checks whether to ask the next runner for %s after curl reports %s",
    async (source, http, expected) => {
      const output = join(root, "output");
      const env = { ...germany(source.slice(3).toUpperCase()), GITHUB_OUTPUT: output };
      writeFileSync(join(root, "bin/curl"), `#!/bin/bash\nprintf '%s' "${http}"\nexit 22\n`);
      writeFileSync(output, "");
      const r = await download(env, source);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain(`copy of the register is used instead: ${source}`);
      expect(readFileSync(output, "utf8")).toBe(expected);
    },
  );

  it("fails when a German state's download doesn't convert, although Overture has a copy", async () => {
    serve("HKO_EPSG25833/addresses.txt", houses(1200));
    // (nor when the portal is gone at the next attempts)
    writeFileSync(join(root, "bin/sleep"), `#!/bin/bash\nrm -rf "${root}/served"\n`);
    chmodSync(join(root, "bin/sleep"), 0o755);
    const r = await download(germany());
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("ERROR: no conversion of: de-be");
    expect(existsSync(jsonl())).toBe(false);
  });

  it("keeps the previous conversion when the files can't be read or hold too little", async () => {
    expect((await download(release(1200), "ov-hr")).code).toBe(0);
    for (const env of [{ OVERTURE_ADDRESSES: join(root, "none.parquet") }, release(5)]) {
      const r = await download({ ...env, FORCE: "1" }, "ov-hr");
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("WARNING: ov-hr failed, its previous conversion stays in use");
      expect(rows()).toHaveLength(1200);
    }
  });

  it("fails when the release is gone from the bucket and there is no conversion", async () => {
    release(1);
    writeFileSync(
      join(root, "bin/curl"),
      "#!/bin/sh\necho '<Prefix>release/2099-01-01.0/</Prefix>'\n",
    );
    const r = await download({}, "ov-hr");
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Overture release \S+ isn't on S3 any more \(there: 2099-01-01\.0 \)/);
    expect(r.out).toContain("ERROR: no conversion of: ov-hr");
  });
});

// BEV's licence asks for the record date in the source note of every release, and the
// script's gate looks for it in all of these: a date changed in only some of them fails here
describe("the Austrian register's source note", () => {
  const repo = resolve(import.meta.dirname, "../../..");
  const notes = [
    ...["", "ar/", "fr/", "nl/", "tr/"].map((l) => `apps/web/public/${l}legal-notice.html`),
    "apps/web/public/impressum.html",
    ...["", "-de", "-fr", "-nl"].map((l) => `apps/android/app/src/main/res/values${l}/strings.xml`),
  ];
  const dates = notes.map(
    (f) => /Stichtagsdaten vom (\d\d\.\d\d\.\d{4})/.exec(readFileSync(join(repo, f), "utf8"))?.[1],
  );
  const matching = `${BEV_LABEL} ${dates[0]}`;
  const other = `${BEV_LABEL} 01.04.2000`;
  const archive = () => join(root, "addresses/raw/at", BEV_ZIP);
  const converted = () => join(root, "addresses/jsonl/at.jsonl");

  it("names the same record date in all ten copies", () => {
    expect(dates.every(Boolean)).toBe(true);
    expect(new Set(dates).size).toBe(1);
  });

  it("reads the record date after the Stichtagsdaten title and reuses the conversion", async () => {
    serveBev(matching);
    const r = await download({}, "at");
    expect(r.code, r.out).toBe(0);
    expect(lines(converted())).toBe(1000);
    const cached = await download({}, "at");
    expect(cached.out).toContain("at: conversion up to date");
  });

  it("keeps a different edition but refuses to convert it even if another date matches", async () => {
    serveBev(`Erstellt am: ${dates[0]}`, other);
    const r = await download({}, "at");
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("at: the data are of 01.04.2000, the source note names another date");
    for (const note of notes) expect(r.out).toContain(note);
    expect(existsSync(archive())).toBe(true);
    expect(existsSync(converted())).toBe(false);
  });

  it.each([
    ["missing", `Erstellt am: ${dates[0]}`],
    ["malformed", `${matching}0`],
    ["conflicting", `${matching}\r\n${other}`],
  ])("rejects a %s record date on a first import", async (_, metadata) => {
    serveBev(metadata);
    const r = await download({}, "at");
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("at: no record date in Aktualitaetsstand.txt");
    expect(existsSync(archive())).toBe(false);
    expect(existsSync(converted())).toBe(false);
  });

  it("does not mistake an undated cached zip for an up-to-date conversion", async () => {
    serveBev();
    mkdirSync(join(root, "addresses/raw/at"), { recursive: true });
    copyFileSync(join(root, "served", BEV_ZIP), archive());
    mkdirSync(join(root, "addresses/jsonl"));
    writeFileSync(converted(), "previous\n");
    const later = new Date(Date.now() + 60_000);
    utimesSync(converted(), later, later);
    const r = await download({}, "at");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("downloading again");
    expect(r.out).toContain("WARNING: at failed, its previous conversion stays in use");
    expect(readFileSync(converted(), "utf8")).toBe("previous\n");
  });
});
