// The page for the phone, on this machine only: node serve.mjs OUT.json [PORT]. Ends when the result is there.
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { read, SIZE } from "./pack.mjs";
const [, , out, port = "8471"] = process.argv, here = (f) => new URL(f, import.meta.url);
const files = { "/": ["index.html", "text/html"], "/worker.mjs": ["worker.mjs", "text/javascript"], "/typing.mjs": ["typing.mjs", "text/javascript"], "/questions.json": ["questions.json", "application/json"], "/search.wasm": ["search.wasm", "application/wasm"] };
let kept = {}; // (what the page before this one measured)
createServer(async (q, r) => {
  try {
    const { pathname: path, searchParams } = new URL(q.url, "http://x");
    r.setHeader("cross-origin-opener-policy", "same-origin"); if (searchParams.get("parts") !== "server") r.setHeader("cross-origin-embedder-policy", "require-corp"); // (isolated: a fine clock in Firefox too; openwebmap.org can be asked only without)
    r.setHeader("cache-control", "no-store");
    if (path !== "/pack" && path !== "/say") console.log(new Date().toISOString().slice(11, 19), q.method, q.url.slice(0, 120), /Android/.test(q.headers["user-agent"] ?? "") ? "(phone)" : "");
    if (q.method === "POST") {
      let body = ""; for await (const c of q) body += c;
      if (path === "/say") console.log(new Date().toISOString().slice(11, 19), body.slice(0, 300));
      r.end();
      if (path === "/kept") kept = JSON.parse(body);
      if (path === "/result") { writeFileSync(out, JSON.stringify({ ...kept, ...JSON.parse(body) })); console.log("result written", out); setTimeout(() => process.exit(0), 300); }
      return;
    }
    if (path === "/pack") {
      const m = /^bytes=(\d+)-(\d+)$/.exec(q.headers.range ?? ""); if (!m) { r.statusCode = 400; return r.end(); }
      const [a, b] = [+m[1], +m[2]]; if (b >= SIZE || b - a > 8e6) { r.statusCode = 416; return r.end(); }
      r.writeHead(206, { "content-range": `bytes ${a}-${b}/${SIZE}`, "content-type": "application/octet-stream" }); return r.end(await read(a, b - a + 1));
    }
    const f = files[path]; if (!f) { r.statusCode = 404; return r.end(); }
    r.setHeader("content-type", f[1]); r.end(readFileSync(here(f[0])));
  } catch (error) { console.log("error", String(error).slice(0, 200)); r.statusCode = 500; r.end(); }
}).listen(+port, "127.0.0.1", () => console.log(`listening on 127.0.0.1:${port}`));
