import { vi } from "vitest";
import type { SourceContext } from "../src/sources/types.ts";

/**
 * A `SourceContext` for calling a source's `poll` in a test: a clock the test moves, the log
 * lines, and a matcher that has every request cached as "no match" (so nothing is drawn, but
 * the item counts still show which data a poll used).
 */
export function pollContext(start: string) {
  let now = Date.parse(start);
  const logs: string[] = [];
  const graph = new AbortController();
  const ctx = {
    userAgent: "test",
    matcher: { cached: () => undefined, match: async () => undefined },
    graphSignal: graph.signal,
    log: (msg: string) => logs.push(msg),
    now: () => now,
  } as unknown as SourceContext;
  return {
    ctx,
    graph,
    logs,
    /** Moves the clock forward. */
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

/**
 * Replaces the global `fetch` with `answer` and returns the list of URLs asked for (cleared by
 * the caller between polls as needed). Undo with `vi.unstubAllGlobals()`.
 */
export function stubFetch(answer: (url: string) => Response | Promise<Response>): string[] {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    return answer(url);
  });
  return urls;
}
