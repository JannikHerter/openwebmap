// scripts/backup.sh: made-up files on a "server" (a folder that a stub `ssh` runs the commands in),
// backed up with the real gpg, tar, rsync and openssl, and restored.
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, expect, it } from "vitest";

const SCRIPT = join(import.meta.dirname, "backup.sh");
const PLACES = "openwebmap/data/places-cache";
const FILES = {
  "openwebmap/infra/.env": "OWM_VERSION=abc\nTOKEN=made-up-secret\n",
  ".config/openwebmap/monitor.env": "MONITOR_PING_URL=https://ping.example/1\n",
  [`${PLACES}/parking-history.json`]: `{"v":1,"sites":{"a":"${"x".repeat(5000)}"}}`,
  [`${PLACES}/venue-history.json`]: '{"v":1,"sites":{}}',
};

let root = "";
const at = (...path: string[]) => join(root, ...path);
function write(path: string, text: string) {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-backup-"));
  for (const [file, text] of Object.entries(FILES)) write(`server/${file}`, text);
  write(`server/${PLACES}/charging-ndw.bin`, "downloaded again by itself");
  write("passphrase", "correct horse battery staple\n");
  write(
    "bin/ssh",
    `#!/usr/bin/env bash
while [[ $1 == -* ]]; do shift 2; done # -o …, rsync's -l <user>
shift # the host
cd "${at("server")}"
if [[ -n $CUT ]]; then HOME="$PWD" bash -c "$*" | head -c 300; exit 255; fi
HOME="$PWD" exec bash -c "$*"
`,
  );
  chmodSync(at("bin/ssh"), 0o755);
  return () => rmSync(root, { recursive: true, force: true });
});

function run(args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number; out: string }>((done) => {
    execFile(
      SCRIPT,
      args,
      {
        env: {
          PATH: `${at("bin")}:${process.env.PATH}`,
          HOME: at("home"),
          OWM_BACKUP_DIR: at("backups"),
          OWM_BACKUP_PASSPHRASE_FILE: at("passphrase"),
          ...env,
        },
      },
      (error, out, err) => done({ code: error ? Number(error.code) : 0, out: out + err }),
    );
  });
}
const backups = () =>
  existsSync(at("backups"))
    ? readdirSync(at("backups"))
        .filter((f) => f !== "archive")
        .map((f) => at("backups", f))
    : [];
/** The newest backup, moved a day back, so that the next one gets another name. */
function yesterdays() {
  const [file = ""] = backups();
  const old = at("backups/server-2026-01-01-000000.tar.gz.gpg");
  execFileSync("mv", [file, old]);
  return old;
}

it("brings back the server's files as they were, and only with the passphrase", async () => {
  const made = await run(["server", "owm@maps.example"]);
  expect(made).toMatchObject({ code: 0 });
  // no complaint so far: worth a line, not a failure
  expect(made.out).toContain(`the server has no ${PLACES}/fuel-complaints.jsonl`);
  expect(made.out).not.toContain("made-up-secret");
  const [backup = "", ...others] = backups();
  expect(others).toEqual([]);

  expect(await run(["restore", backup, at("restored")])).toMatchObject({ code: 0 });
  for (const [file, text] of Object.entries(FILES))
    expect(readFileSync(at("restored", file), "utf8")).toBe(text);
  expect(readdirSync(at("restored", PLACES)).sort()).toEqual([
    "parking-history.json",
    "venue-history.json",
  ]);
  // never over files that are there
  expect((await run(["restore", backup, at("restored")])).out).toContain("exists already");

  write("passphrase", "another passphrase, long enough");
  expect(await run(["check", backup])).toMatchObject({ code: 1 });
  expect(await run(["restore", backup, at("other")])).toMatchObject({ code: 1 });
  expect(existsSync(at("other"))).toBe(false);
  const mixed = await run(["server", "owm@maps.example"]);
  expect(mixed.out).toContain("doesn't open with this passphrase");
  expect(backups()).toEqual([backup]);
});

it("saves nothing when the connection breaks off or the passphrase is short", async () => {
  expect(await run(["server", "owm@maps.example"], { CUT: "1" })).toMatchObject({ code: 1 });
  expect(backups()).toEqual([]);
  write("passphrase", "short");
  expect((await run(["server", "owm@maps.example"])).out).toContain("at least 20 characters");
  expect(backups()).toEqual([]);
});

it("says so when the server lost what it had learnt", async () => {
  write(`server/${PLACES}/fuel-complaints.jsonl`, '{"type":"made up"}\n');
  await run(["server", "owm@maps.example"]);
  const before = yesterdays();
  write(`server/${PLACES}/parking-history.json`, '{"v":1,"sites":{}}');
  rmSync(at("server", PLACES, "venue-history.json"));
  rmSync(at("server", PLACES, "fuel-complaints.jsonl")); // sent
  const { code, out } = await run(["server", "owm@maps.example"]);
  expect(code).toBe(1);
  expect(out).toMatch(/parking-history\.json: 50\d\d bytes before, 18 now/);
  expect(out).toMatch(/venue-history\.json: 18 bytes before, 0 now/);
  expect(out).not.toContain("complaints.jsonl:");
  expect(backups()).toHaveLength(2);
  expect(backups()).toContain(before);
});

it("copies the feed archive once there is one, and keeps what the server damages", async () => {
  write("server/openwebmap/data/archive/flow/2026-01-01.zst", "monday");
  expect(await run(["server", "owm@maps.example"])).toMatchObject({ code: 0 });
  yesterdays();
  write("server/openwebmap/data/archive/flow/2026-01-01.zst", "mon"); // cut short
  write("server/openwebmap/data/archive/flow/2026-01-02.zst", "tues");
  expect(await run(["server", "owm@maps.example"])).toMatchObject({ code: 0 });
  write("server/openwebmap/data/archive/flow/2026-01-02.zst", "tuesday"); // still being written
  expect(await run(["server", "owm@maps.example"])).toMatchObject({ code: 0 });
  expect(readFileSync(at("backups/archive/flow/2026-01-01.zst"), "utf8")).toBe("monday");
  expect(readFileSync(at("backups/archive/flow/2026-01-02.zst"), "utf8")).toBe("tuesday");
});

it("backs up the signing key only if it opens with the password next to it", async () => {
  expect((await run(["key"])).out).toContain("isn't on this computer");

  const config = "home/.config/openwebmap";
  const properties = (password: string) =>
    `storeFile=${at("home/keys/release.p12")}\nstorePassword=${password}\nkeyAlias=map\nkeyPassword=${password}\n`;
  write(`${config}/android-signing.properties`, properties("wrong"));
  mkdirSync(at("home/keys"), { recursive: true });
  const openssl = (...args: string[]) =>
    execFileSync("openssl", args, { cwd: root, stdio: "pipe" });
  const cert = ["-keyout", "key.pem", "-out", "cert.pem", "-subj", "/CN=Test"];
  openssl(
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-nodes",
    ...cert,
  );
  const to = ["-out", "home/keys/release.p12", "-name", "map", "-passout", "pass:pass:word"];
  openssl("pkcs12", "-export", "-inkey", "key.pem", "-in", "cert.pem", ...to);
  const failed = await run(["key"]);
  expect(failed).toMatchObject({ code: 1 });
  expect(failed.out).toContain("release.p12 doesn't open");
  expect(backups()).toEqual([]);

  // (Java's properties files may escape a colon)
  write(`${config}/android-signing.properties`, properties("pass\\:word"));
  const made = await run(["key"]);
  expect(made).toMatchObject({ code: 0 });
  const [backup = ""] = backups();
  const fingerprint = openssl("x509", "-in", "cert.pem", "-noout", "-fingerprint", "-sha256");
  const checked = await run(["check", backup]);
  expect(checked.out).toContain(`the key opens. ${fingerprint}`);
  expect(made.out + checked.out).not.toMatch(/pass\\?:word|PRIVATE KEY/);

  await run(["restore", backup, at("restored")]);
  expect(readFileSync(at("restored/release.p12"))).toEqual(
    readFileSync(at("home/keys/release.p12")),
  );
  expect(readdirSync(at("restored"))).toHaveLength(2);
});
