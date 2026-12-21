import { describe, expect, it } from "vitest";
import { SharedSearch } from "./sharedSearch.ts";

describe("SharedSearch", () => {
  function setup() {
    let now = true;
    const searches: Array<{
      signal: AbortSignal;
      resolve: (answer: string) => void;
      reject: (error: Error) => void;
    }> = [];
    const shared = new SharedSearch<string>(() => now);
    const start = (signal: AbortSignal) =>
      new Promise<string>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
        searches.push({ signal, resolve, reject });
      });
    return {
      shared,
      searches,
      ask: (key: string, signal?: AbortSignal) => shared.ask(key, start, signal),
      expire: () => {
        now = false;
      },
    };
  }
  const settled = () => new Promise((done) => setTimeout(done));

  it("goes on when the opened route takes it over in the same task", async () => {
    const { shared, searches, ask } = setup();
    const tab = new AbortController();
    const time = ask("a", tab.signal).catch((e: Error) => e.name);
    tab.abort();
    const route = shared.take("a");
    expect(await time).toBe("AbortError");
    expect(searches[0]?.signal.aborted).toBe(false);
    searches[0]?.resolve("answer");
    expect(await route?.answer).toBe("answer");
    // the route has it now: the next one asks again
    expect(shared.take("a")).toBeUndefined();
  });

  it("is cancelled once nobody waits for it, and then can't be joined", async () => {
    const { shared, searches, ask } = setup();
    const [first, second] = [new AbortController(), new AbortController()];
    const waits = [ask("a", first.signal), ask("a", second.signal)].map((w) => w.catch(() => {}));
    expect(searches).toHaveLength(1);
    first.abort();
    await settled();
    expect(searches[0]?.signal.aborted).toBe(false);
    second.abort();
    await Promise.all(waits);
    await settled();
    expect(searches[0]?.signal.aborted).toBe(true);
    expect(shared.take("a")).toBeUndefined();
  });

  it("stays with the tab when its route is closed before the answer", async () => {
    const { shared, searches, ask } = setup();
    const [tab, route] = [new AbortController(), new AbortController()];
    ask("a", tab.signal).catch(() => {});
    tab.abort();
    shared.take("a", route.signal)?.answer.catch(() => {});
    await settled();
    route.abort();
    const again = ask("a");
    await settled();
    expect(searches).toHaveLength(1);
    searches[0]?.resolve("answer");
    expect(await again).toBe("answer");
    expect(await shared.take("a")?.answer).toBe("answer");
  });

  it("keeps an answer when the one who asked for it leaves", async () => {
    const { shared, searches, ask } = setup();
    const tab = new AbortController();
    const time = ask("a", tab.signal);
    searches[0]?.resolve("answer");
    await time;
    tab.abort();
    await settled();
    expect(await shared.take("a")?.answer).toBe("answer");
  });

  it.each(["another key", "too old", "forgotten", "failed"])("is not taken: %s", async (why) => {
    const { shared, searches, ask, expire } = setup();
    const time = ask("a");
    if (why === "failed") searches[0]?.reject(new Error("offline"));
    else searches[0]?.resolve("answer");
    expect(await time.catch((e: Error) => e.message)).toBe(why === "failed" ? "offline" : "answer");
    if (why === "too old") expire();
    if (why === "forgotten") shared.forget();
    expect(shared.take(why === "another key" ? "b" : "a")).toBeUndefined();
  });

  it("still answers those waiting when it is forgotten", async () => {
    const { shared, searches, ask } = setup();
    const time = ask("a");
    shared.forget();
    expect(shared.take("a")).toBeUndefined();
    searches[0]?.resolve("answer");
    expect(await time).toBe("answer");
  });
});
