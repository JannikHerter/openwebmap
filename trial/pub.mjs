// A publisher: a valid GTFS-RT message (header 2.0 with the time of now, one alert) for any path.
import { createServer } from "node:http";
const varint = (n) => { const o = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
let asked = 0;
createServer((q, r) => {
  if (q.url === "/asked") return r.end(String(asked));
  asked++;
  const h = [0x0a, 3, 0x32, 0x2e, 0x30, 0x18, ...varint(Math.floor(Date.now() / 1000))];
  r.end(Buffer.from([0x0a, h.length, ...h, 0x12, 5, 0x0a, 1, 0x78, 0x2a, 0]));
}).listen(9000);
