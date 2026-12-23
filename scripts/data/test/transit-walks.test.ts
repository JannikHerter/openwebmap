// scripts/data/transit-walks.py against a stand-in for Valhalla.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = resolve(import.meta.dirname, "../transit-walks.py");
const TODAY = Math.floor(Date.now() / 86_400_000);
/** Three stops on a line, 111 m apart each, and one on an island. */
const [A, B, C, ISLAND] = ["5000000 800000", "5000100 800000", "5000200 800000", "5000100 800300"];

let dir = "";
let server: Server;
let asked: Array<{ from: string; to: string[] }> = [];
/** Valhalla's seconds for a target; no entry: 200. */
let seconds: Record<string, number | null> = {};
let down = false;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "owm-transit-walks-"));
  asked = [];
  seconds = {};
  down = false;
  server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    const id = (p: { lat: number; lon: number }) =>
      `${Math.round(p.lat * 1e5)} ${Math.round(p.lon * 1e5)}`;
    const to: string[] = body.targets.map(id);
    asked.push({ from: id(body.sources[0]), to });
    if (down) res.writeHead(502).end("{}");
    else if (to.includes(ISLAND as string) || id(body.sources[0]) === ISLAND)
      res.writeHead(400).end('{"error_code":170}');
    else
      res.end(
        JSON.stringify({
          sources_to_targets: [to.map((t) => ({ time: t in seconds ? seconds[t] : 200 }))],
        }),
      );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterEach(async () => {
  await new Promise((done) => server.close(done));
  rmSync(dir, { recursive: true, force: true });
});

/** Runs the script; returns what it printed and the walks file after it. */
async function run(known: string[] | undefined, wanted: string[]) {
  const walks = join(dir, "walks.txt");
  const list = join(dir, "wanted.txt");
  if (known) writeFileSync(walks, known.map((l) => `${l}\n`).join(""));
  writeFileSync(list, wanted.map((l) => `${l}\n`).join(""));
  const { port } = server.address() as AddressInfo;
  const args = ["-I", script, walks, list, "--url", `http://127.0.0.1:${port}/api`];
  const p = spawn("python3", [...args, "--parallel", "1"]);
  let out = "";
  p.stdout.on("data", (d) => {
    out += d;
  });
  p.stderr.on("data", (d) => {
    out += d;
  });
  const code = await new Promise((done) => p.on("close", done));
  return { code, out, walks: readFileSync(walks, "utf8").trim().split("\n") };
}

describe("transit-walks.py", () => {
  it("asks for the wanted walks from the stop they share, never quicker than straight on", async () => {
    seconds = { [C as string]: 20 };
    const r = await run(undefined, [`${A} ${B}`, `${B} ${C}`]);
    expect(asked).toEqual([{ from: B, to: [A, C] }]);
    // 111 m in 20 s: the way from the stop to the street isn't in Valhalla's time
    expect(r.walks).toEqual([`${A} ${B} 200 ${TODAY}`, `${B} ${C} 93 ${TODAY}`]);
    expect(r.code).toBe(0);
  });

  it("keeps a pair without a way as 0, and one such stop doesn't take the others with it", async () => {
    seconds = { [C as string]: null };
    const r = await run([], [`${A} ${B}`, `${A} ${ISLAND}`, `${A} ${C}`]);
    expect(r.walks).toEqual([
      `${A} ${B} 200 ${TODAY}`,
      `${A} ${ISLAND} 0 ${TODAY}`,
      `${A} ${C} 0 ${TODAY}`,
    ]);
  });

  it("asks for nothing it knows, but again for old walks, and sooner where there was no way", async () => {
    const r = await run(
      [`${A} ${B} 150 ${TODAY - 91}`, `${A} ${C} 0 ${TODAY - 8}`, `${B} ${C} 150 ${TODAY - 8}`],
      [`${B} ${C}`],
    );
    expect(asked).toEqual([{ from: A, to: [C, B] }]);
    expect(r.walks).toEqual([
      `${A} ${B} 200 ${TODAY}`,
      `${A} ${C} 200 ${TODAY}`,
      `${B} ${C} 150 ${TODAY - 8}`,
    ]);
  });

  it("doesn't ask for each pair of a stop outside Valhalla's map", async () => {
    const r = await run([], [`${ISLAND} ${A}`, `${ISLAND} ${B}`, `${ISLAND} ${C}`]);
    expect(asked).toHaveLength(2);
    expect(r.walks).toHaveLength(3);
  });

  it("leaves the walks as they are when Valhalla doesn't answer", async () => {
    down = true;
    const known = [`${A} ${B} 150 ${TODAY - 91}`];
    const r = await run(known, [`${B} ${C}`]);
    expect(r.code).toBe(0);
    expect(r.walks).toEqual(known);
    expect(r.out).toContain("0 of 1 new ones");
  });
});
