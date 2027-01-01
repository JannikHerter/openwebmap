import { measure } from "./typing.mjs";
const parts = new URLSearchParams(location.search).get("parts") ?? undefined;
const read = async (at, n) => {
  const r = await fetch("/pack", { headers: { range: `bytes=${at}-${at + n - 1}` } });
  if (r.status !== 206) throw new Error(`pack: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
};
try {
  const code = await (await fetch("/search.wasm")).arrayBuffer(), size = 14390271851, tail = await read(size - 32, 32);
  const env = { code, module: await WebAssembly.compile(code), size, root: new DataView(tail.buffer).getBigUint64(8, true), read, server: "https://openwebmap.org/api/search" };
  await measure(env, await (await fetch("/questions.json")).json(), (k, v) => postMessage([k, v]), { parts });
  postMessage(["done"]);
} catch (error) { postMessage(["failed", String(error?.stack ?? error)]); }
