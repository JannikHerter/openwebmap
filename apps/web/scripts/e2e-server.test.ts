import { once } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";

// Skip the bundle build and the network listener. Keep the runner's pipe a real stream.
vi.mock("../../../scripts/dev/cache.ts", () => ({ cacheDir: () => ".", cached: () => "bundle" }));
const close = vi.fn();
vi.mock("vite", () => ({ preview: async () => ({ close }) }));

// The timeout includes loading the server module. Allow a minute on busy machines.
it("closes the test bundle server when Playwright's stdin pipe ends", async () => {
  const stdin = new PassThrough();
  vi.stubGlobal("process", { ...process, stdin });
  try {
    await import("./e2e-server.ts");
    expect(close).not.toHaveBeenCalled();
    const ended = once(stdin, "end");
    stdin.end();
    await ended;
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
}, 60_000);
