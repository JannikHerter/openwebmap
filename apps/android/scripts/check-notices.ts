/** Check the APK after resource shrinking, including the native files that Maven can't list. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const app = join(import.meta.dirname, "../app");
const apk = process.argv[2];
if (!apk) throw new Error("Usage: node scripts/check-notices.ts <release.apk>");
const entries = execFileSync("unzip", ["-Z1", apk], { encoding: "utf8" }).trim().split("\n");
const extract = (name: string) => execFileSync("unzip", ["-p", apk, name], { encoding: "utf8" });

const native = [
  "libandroidx.graphics.path.so",
  "libmaplibre.so",
  "libowm.so",
  "libvalhalla-wrapper.so",
];
const expected = ["arm64-v8a", "armeabi-v7a", "x86_64"].flatMap((abi) =>
  native.map((file) => `lib/${abi}/${file}`),
);
assert.deepEqual(entries.filter((name) => name.endsWith(".so")).sort(), expected.sort());

// R8 can shorten the entry's name. Match the bytes of this build's resource.
const resource = readFileSync(
  join(app, "build/generated/aboutLibraries/release/res/raw/aboutlibraries.json"),
  "utf8",
);
const path = entries.find(
  (name) => name.startsWith("res/") && name.endsWith(".json") && extract(name) === resource,
);
assert.ok(path, "Missing or stale release aboutlibraries.json in APK");
const { libraries, licenses } = JSON.parse(resource);
for (const id of ["MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Apache-2.0"]) {
  const { content } = JSON.parse(
    readFileSync(join(app, `aboutlibraries/licenses/${id}.json`), "utf8"),
  );
  assert.equal(licenses[id].content, content, `Stale ${id} notices`);
  assert.ok(!content.includes("<year>"), `Template in ${id}`);
}
assert.ok(licenses["BSD-3-Clause"].content.includes(extract("assets/terrain/LICENSE.txt").trim()));
for (const name of ["maplibre-native", "maplibre-gl", "valhalla"]) {
  const file = `assets/notices/${name}.txt`;
  assert.equal(extract(file), readFileSync(join(app, "src/main", file), "utf8"), file);
}
console.log(
  `${libraries.length} entries in ${path}, ${expected.length} native files and all notice texts verified`,
);
