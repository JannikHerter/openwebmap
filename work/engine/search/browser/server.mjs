// The test server of the browser measurement: HTTP/2 with TLS, as openwebmap.org has. node server.mjs PORT DIST FILES GEOCODER
// DIST: the production build. FILES: /tiles/ (search.json, the module, the pack). GEOCODER: http://… of today's server.
// Everything else of the API is 404 (no map tiles, no traffic: only the search is measured). SLOW=4: the engine computes so
// many times slower, like a phone (CPU throttling in Chromium doesn't reach a worker).
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { createSecureServer } from "node:http2";
import { request } from "node:http";
import { extname, join } from "node:path";
import { gzipSync } from "node:zlib";
const [, , port, dist, files, geocoder] = process.argv;
const slow = Number(process.env.SLOW ?? 1), dir = process.env.TMPDIR ?? "/tmp";
execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-keyout", `${dir}/k.pem`, "-out", `${dir}/c.pem`], { stdio: "ignore" });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
// the wrapped step waits as long again as it computed, slow - 1 times
const wrap = `{const i=WebAssembly.instantiate;WebAssembly.instantiate=async(m,o)=>{const x=await i.call(WebAssembly,m,o);if(!(m instanceof WebAssembly.Module))return x;const e={...x.exports},s=e.owm_step;${process.env.DEBUG ? 'const q=e.owm_start,f=self.fetch;e.owm_start=(n,k,kl,r,l)=>{const t=new TextDecoder().decode(new Uint8Array(e.memory.buffer,r,l)),j=q(n,k,kl,r,l);console.log(Math.round(performance.now()),"start",j,decodeURIComponent(t));return j};self.fetch=async(u,o)=>{const t=performance.now(),r=await f(u,o),b=await r.clone().arrayBuffer();console.log(Math.round(performance.now()),"loaded",b.byteLength,"in",Math.round(performance.now()-t));return r};' : ''}e.owm_step=(...a)=>{const t=performance.now(),r=s(...a),until=t+(performance.now()-t)*${slow};while(performance.now()<until);${process.env.DEBUG ? 'console.log(Math.round(performance.now()),"job",a[1],r?"done":"load",Math.round((performance.now()-t)/'+slow+'));' : ''}return r};return{exports:e}}}\n`;
const open = new Map();
const server = createSecureServer({ key: readFileSync(`${dir}/k.pem`), cert: readFileSync(`${dir}/c.pem`), allowHTTP1: true });
server.on("request", (req, res) => {
  const url = new URL(req.url, "https://x"), path = url.pathname;
  if (path.startsWith("/api/search/")) {
    return request(geocoder + req.url.slice("/api/search".length), (r) => {
      const parts = [];
      r.on("data", (d) => parts.push(d)).on("end", () => {
        const body = gzipSync(Buffer.concat(parts));
        res.writeHead(r.statusCode, { "content-type": "application/json", "content-encoding": "gzip" }).end(body);
      });
    }).on("error", () => res.writeHead(502).end()).end();
  }
  if (path.startsWith("/api/") || path.startsWith("/map-") || path.includes("..")) return res.writeHead(404).end();
  if (path.startsWith("/tiles/")) {
    const file = join(files, path.slice(7));
    if (!existsSync(file)) return res.writeHead(404).end();
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    if (!range) {
      const br = existsSync(`${file}.br`) ? { "content-encoding": "br" } : {};
      return res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream", ...br }).end(readFileSync(br["content-encoding"] ? `${file}.br` : file));
    }
    if (!open.has(file)) open.set(file, openSync(file, "r"));
    const at = Number(range[1]), body = Buffer.alloc(Number(range[2]) - at + 1);
    readSync(open.get(file), body, 0, body.length, at);
    return res.writeHead(206, { "content-type": "application/octet-stream", "content-range": `bytes ${at}-${range[2]}/${fstatSync(open.get(file)).size}`, "cache-control": "max-age=31536000, immutable" }).end(body);
  }
  let file = join(dist, path);
  if (!existsSync(file) || !statSync(file).isFile()) { if (extname(path)) return res.writeHead(404).end(); file = join(dist, "index.html"); }
  const type = { "content-type": types[extname(file)] ?? "application/octet-stream" };
  if (slow > 1 && /search\.worker/.test(path)) return res.writeHead(200, type).end(wrap + readFileSync(file, "utf8"));
  if (existsSync(`${file}.br`) && /\bbr\b/.test(req.headers["accept-encoding"] ?? "")) return res.writeHead(200, { ...type, "content-encoding": "br" }).end(readFileSync(`${file}.br`));
  res.writeHead(200, type).end(readFileSync(file));
});
server.listen(Number(port), "127.0.0.1", () => console.log("ready"));
