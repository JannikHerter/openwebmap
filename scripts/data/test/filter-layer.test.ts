import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const script = join(import.meta.dirname, "../filter-layer.sh");

// Stand in for the three container calls. Unsorted data must still work
// for a custom transit-lines input. A read error must stop the build.
function filter(data: string) {
  const dir = mkdtempSync(join(tmpdir(), "owm-layer-"));
  try {
    writeFileSync(join(dir, "in.pbf"), data);
    const result = spawnSync(
      "bash",
      [
        "-ec",
        `source "$1"
run() {
  case "$1 $2" in
    "osmium tags-filter") cp "$3" "$6" ;;
    "osmium fileinfo")
      [[ $6 == data.objects_ordered && -s $7 ]] || return 23
      if sort -C "$7"; then echo yes; else echo no; fi ;;
    "osmium sort") echo sorting; sort "$3" -o "$5" ;;
    *) return 1 ;;
  esac
}
filter_layer "$PWD" in.pbf r/route=bus`,
        "bash",
        script,
      ],
      { cwd: dir, encoding: "utf8" },
    );
    return {
      status: result.status,
      sorted: result.stdout.includes("sorting"),
      data: readFileSync(join(dir, "filtered.osm.pbf"), "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("keeps ordered layer inputs and still sorts a custom extract if needed", () => {
  expect(filter("1\n2\n")).toEqual({ status: 0, sorted: false, data: "1\n2\n" });
  expect(filter("2\n1\n")).toEqual({ status: 0, sorted: true, data: "1\n2\n" });
  expect(filter("")).toEqual({ status: 23, sorted: false, data: "" });
});
