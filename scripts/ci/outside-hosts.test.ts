// docs/data-sources/hosts.md names every outside host in the code of our services, and no other.
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../..");
const PAGE = "docs/data-sources/hosts.md";
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** Not services: the clients, which only talk to our gateway, and a build tool. */
const OTHER_APPS = ["android", "tiles", "web"];
/** Tables of licences and credits: links and nothing else. */
const LINK_TABLES = [
  "apps/transit/src/publishers.ts",
  "packages/shared/src/licenses.ts",
  "packages/shared/src/transit-attribution.ts",
];
/** What we show next to the data, whatever the file. */
const LINK_FIELD = /^\s*(homepage|licen[cs]eUrl|sourceUrl)\b/;

/**
 * The outside hosts in a source file, without those in comments and in `LINK_FIELD`s. A host that
 * is put together counts as `*.wikipedia.org`, or as `*` when nothing of it is known.
 */
function hostsIn(source: string): string[] {
  const found = new Set<string>();
  let previous = "";
  for (const line of source.split("\n")) {
    const comment = /^\s*(\/\/|\/?\*)/.test(line);
    // (Biome puts a long value on the line after its name)
    const link = LINK_FIELD.test(line) || (/:\s*$/.test(previous) && LINK_FIELD.test(previous));
    previous = line;
    if (comment || link) continue;
    const code = line
      .replace(/(^|\s)\/\/\s.*$/, "")
      // our own address in the log
      .replaceAll(`$\{info.address}`, "localhost")
      // in a regular expression
      .replaceAll("\\/", "/")
      .replaceAll("\\.", ".");
    for (const [, host = ""] of code.matchAll(/\bhttps?:\/\/((?:\$\{[^}]*\}|[\w.-])+)/g)) {
      const name = host.replace(/\$\{[^}]*\}/g, "*").toLowerCase();
      // (not "localhost", a container's name or an IP address)
      if (/\.[a-z]{2,}$/.test(name) || name.endsWith("*")) found.add(name);
    }
  }
  return [...found];
}

/** The services' own code and that of our packages they use: host → a file that has it. */
function hostsOfServices(): Map<string, string> {
  const packages = new Map(
    globSync("packages/*/package.json", { cwd: ROOT }).map((path) => [
      JSON.parse(read(path)).name as string,
      path,
    ]),
  );
  const services = globSync("apps/*/package.json", { cwd: ROOT }).filter(
    (path) => !OTHER_APPS.includes(path.split("/")[1] ?? ""),
  );
  const used = services.flatMap((path) =>
    Object.keys(JSON.parse(read(path)).dependencies ?? {}).flatMap((n) => packages.get(n) ?? []),
  );
  const folders = new Set(
    [...services, ...used].map((path) => path.replace("package.json", "src")),
  );
  const hosts = new Map<string, string>();
  for (const folder of folders)
    for (const file of globSync(`${folder}/**/*.{ts,rs}`, { cwd: ROOT }).sort())
      if (!file.endsWith(".test.ts") && !LINK_TABLES.includes(file))
        for (const host of hostsIn(read(file))) if (!hosts.has(host)) hosts.set(host, file);
  return hosts;
}

/** The page's tables and its list of links, by heading: the cells of each row. */
function listed(heading: string): string[][] {
  const [, section = ""] = read(PAGE).split(`\n## ${heading}\n`);
  const [body = ""] = section.split("\n## ");
  return body
    .split("\n")
    .filter((line) => /^(\| (?!Host )|- )/.test(line))
    .map((line) =>
      line
        .replace(/^(\||-) | \|$/g, "")
        .split(" | ")
        .map((cell) => cell.trim()),
    );
}

const timed = listed("Nothing about a request");
const requested = listed("Because of a request");
const links = listed("Only links");

it("finds the hosts in code, not in comments and credits", () => {
  expect(
    hostsIn(`
      // https://comment.example/terms
       * https://comment.example/docs
      const URL = "https://feed.example/a"; // see https://comment.example
      homepage: "https://credit.example/",
      homepage:
        "https://credit.example/a-long-one",
      url: \`https://$\{lang}.wikipedia.org/wiki/$\{title}\`,
      const at = \`https://$\{portal}/api\`;
      /https:\\/\\/files\\.example\\.org\\/[^"]*/.exec(page);
      log(\`listening on http://$\{info.address}:$\{info.port}\`);
      env("URL", "http://localhost:8002"), new URL(path, "http://x"), "http://127.0.0.1:1"
      url.startsWith("https://") || "HTTPS"
    `),
  ).toEqual(["feed.example", "*.wikipedia.org", "*", "files.example.org"]);
});

it("every outside host of the services is on the page", () => {
  const known = new Set([...timed, ...requested, ...links].map(([host]) => host));
  const hosts = hostsOfServices();
  // (the scan itself still works)
  expect(hosts.size).toBeGreaterThan(100);
  expect(
    [...hosts].filter(([host]) => !known.has(host)).map(([host, file]) => `${host} (${file})`),
    `Add a line for each of these hosts to ${PAGE}: what for, licence and what we send, or only its ` +
      'name under "Only links" if we never contact it (a "*": write the address in full in the code)',
  ).toEqual([]);
  expect(
    [...known].filter((host) => !hosts.has(host ?? "")),
    `Not in the code any more: remove these lines from ${PAGE}`,
  ).toEqual([]);
});

it("the page is sorted, complete and names each host once", () => {
  for (const [rows, cells] of [
    [timed, 3],
    [requested, 5],
    [links, 1],
  ] as const) {
    const hosts = rows.map(([host]) => host);
    expect(hosts, `sort the lines of ${PAGE} by host`).toEqual([...hosts].sort());
    expect(
      rows.filter((row) => row.length !== cells || row.some((cell) => !cell)),
      `fill in every column (${PAGE})`,
    ).toEqual([]);
  }
  const all = [...timed, ...requested, ...links].map(([host]) => host);
  expect(
    all.filter((host, i) => all.indexOf(host) !== i),
    `in ${PAGE} twice: a host asked because of a request belongs only there`,
  ).toEqual([]);
});

it("the privacy pages have the sections the page names", () => {
  const sections = new Set(requested.map((row) => row[4]));
  const pages = globSync("apps/web/public/{privacy,datenschutz,*/privacy}.html", { cwd: ROOT });
  expect(pages).toHaveLength(6);
  for (const page of pages)
    for (const section of sections)
      expect(read(page), `${page}, a section from ${PAGE}`).toContain(`<h2 id="${section}">`);
});
