import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPatiently, withTimeout } from "./http.ts";

describe("withTimeout", () => {
  it("aborts with a TimeoutError after the deadline", async () => {
    const signal = withTimeout(undefined, 0);
    expect(signal.aborted).toBe(false);
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    expect(signal.aborted).toBe(true);
    expect((signal.reason as Error).name).toBe("TimeoutError");
  });
  it("still follows the caller's abort", () => {
    const controller = new AbortController();
    const signal = withTimeout(controller.signal, 10_000);
    controller.abort();
    expect(signal.aborted).toBe(true);
    expect((signal.reason as Error).name).toBe("AbortError");
  });
});

describe("fetchPatiently", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const server = (...answers: Response[]) => {
    const fetch = vi.fn(async () => answers.shift() ?? new Response("late"));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  const refused = () => new Response("", { status: 429, headers: { "retry-after": "7" } });

  it("asks again after the time the server names", async () => {
    vi.useFakeTimers();
    const fetch = server(refused(), refused(), new Response("tile"));
    const answer = fetchPatiently("/tiles/basemap.pmtiles", {});
    await vi.advanceTimersByTimeAsync(6_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(await (await answer).text()).toBe("tile");
  });
  it("stops waiting when the piece isn't needed any more", async () => {
    vi.useFakeTimers();
    const fetch = server(refused());
    const controller = new AbortController();
    const answer = fetchPatiently("/tiles/basemap.pmtiles", { signal: controller.signal });
    const failed = expect(answer).rejects.toThrow(/abort/i);
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    await failed;
    expect(vi.getTimerCount()).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("hands on every other answer", async () => {
    server(new Response("", { status: 503 }));
    expect((await fetchPatiently("/tiles/basemap.pmtiles", {})).status).toBe(503);
  });
});
