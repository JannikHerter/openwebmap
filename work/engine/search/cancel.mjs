// Whether what a cancelled question was loading is there for the next one: node cancel.mjs (from the browser branch's root)
import { openSync, readFileSync, readSync } from "node:fs";
const S = new URL(".", import.meta.url).pathname;
const { EngineHost } = await import(`${process.cwd()}/apps/web/src/engine/host.ts`);
const { pack } = JSON.parse(readFileSync(`${S}browser/files/search.json`));
const fd = openSync(`${S}browser/files/search.pack`, "r"), module = new WebAssembly.Module(readFileSync(`${S}browser/files/search.wasm`));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = async (cancel) => {
  let open = 0;
  const read = async (_u, o, l) => { open++; const b = new Uint8Array(l); readSync(fd, b, 0, l, o); await wait(60); open--; return b; };
  const host = await EngineHost.load(module, read, 24 << 20);
  host.dataset("search", [{ ...pack, url: "x" }]);
  const ask = (q, signal) => host.ask("search", new TextEncoder().encode(`/api?q=${encodeURIComponent(q)}&lang=de&lon=7.0&lat=50.9&zoom=13`), signal);
  await ask("", undefined);
  if (cancel) {
    const c = new AbortController(), a = ask("Aachener Str", c.signal).catch((e) => e.name);
    while (!open) await wait(1);
    c.abort();
    console.log("cancelled:", await a, "- requests still running:", open);
    while (open) await wait(5);
  }
  const { cost } = await ask("Aachener Str", undefined);
  console.log(cancel ? "after a cancelled one:" : "alone:               ", JSON.stringify(cost));
};
await run(false); await run(true); process.exit(0);
