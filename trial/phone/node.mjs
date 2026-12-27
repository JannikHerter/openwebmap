// The same in Node: node node.mjs OUT.json [SLOW] [PARTS]. With WARM=1 only so that every piece of the pack lies on this disk (6 pairs at a time).
import { readFileSync, writeFileSync } from "node:fs";
import { answer, engine, measure, NETS, type } from "./typing.mjs";
import { read, SIZE, stats } from "./pack.mjs";
const here = (f) => new URL(f, import.meta.url), [, , out, slow = "1", parts] = process.argv;
const code = readFileSync(process.env.MODULE ?? here("search.wasm")), tail = await read(SIZE - 32, 32);
const env = { code, module: await WebAssembly.compile(code), size: SIZE, root: new DataView(tail.buffer).getBigUint64(8, true), read };
const questions = JSON.parse(readFileSync(here("questions.json"), "utf8"));
if (process.env.WARM) {
  const todo = [
    ...questions.pasted.map((p) => async () => answer(env, await engine(env), `/api?${new URLSearchParams({ ...p, limit: 8 })}&details=0`)),
    ...questions.pairs.map((p) => async () => { await type(env, p, NETS.fast); await type(env, p, NETS.slow); }),
  ];
  let n = 0; await Promise.all(Array.from({ length: 10 }, async () => { while (n < todo.length) await todo[n++](); }));
  console.log(`${todo.length} done, ${(stats.fetched / 1e6).toFixed(0)} MB loaded`);
} else {
  const result = { where: `node ${process.version}, x${slow}` };
  await measure(env, questions, (k, v) => { if (k !== "progress") result[k] = v; }, { slow: +slow, parts });
  writeFileSync(out, JSON.stringify(result));
}
process.exit(0);
