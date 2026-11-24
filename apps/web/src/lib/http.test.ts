import { describe, expect, it } from "vitest";
import { withTimeout } from "./http.ts";

describe("withTimeout", () => {
  it("aborts with a TimeoutError after the deadline", async () => {
    const signal = withTimeout(undefined, 20);
    await new Promise((r) => setTimeout(r, 40));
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
