import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
const real = globalThis.fetch;
const get = (f) => gunzipSync(readFileSync(new URL(f, import.meta.url)));
const files = { "incidenciesGML.xml": get("./1418.xml.gz"), "incidenciesRSS.xml": get("./1418.rss.gz") };
globalThis.fetch = (u, o) => { const f = files[String(u).split("/").at(-1)]; return f ? Promise.resolve(new Response(f)) : real(u, o); };
const shift = Date.now() - Date.parse("2026-12-24T13:20:00Z"), now = Date.now;
Date.now = () => now() - shift;
