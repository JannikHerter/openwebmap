import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PACKAGE } from "./build.ts";

/**
 * The real Valhalla in a process of its own: started by `Real` (real.ts), asked through messages.
 * Each worker thread opens the graph and traffic.tar at its first question and keeps those files, so
 * `Real` gives it one thread only: with four, answers after a swap mix the old and the new.
 */
const [dir] = process.argv.slice(2) as [string];
const { Actor } = createRequire(import.meta.url)(PACKAGE);
const { actor } = new Actor(readFileSync(join(dir, "valhalla.json"), "utf8"));

const METHODS: Record<string, string> = {
  "/route": "route",
  "/locate": "locate",
  "/trace_attributes": "traceAttributes",
  "/trace_route": "traceRoute",
  "/status": "status",
};

process.on("message", async ({ id, path, body }: { id: number; path: string; body: string }) => {
  const began = process.cpuUsage();
  const answer = await (actor[METHODS[path] as string](body, false) as Promise<string>).then(
    (text) => ({ text }),
    (error) => ({ error: { ...error, message: String(error?.message ?? error) } }),
  );
  const { user, system } = process.cpuUsage(began);
  process.send?.({ id, ...answer, cpuMs: (user + system) / 1000 });
});
process.send?.({ id: 0 });
