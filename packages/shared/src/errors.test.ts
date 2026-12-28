import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { describeError } from "./errors.ts";

describe("describeError", () => {
  it("says why a fetch failed", async () => {
    // a port nobody listens on any more
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as { port: number };
    await new Promise((done) => server.close(done));

    const err = await fetch(`http://127.0.0.1:${port}/`).catch((e: unknown) => e);
    expect(describeError(err)).toBe("fetch failed (ECONNREFUSED)");
  });

  it("takes the cause's message where it has no code", () => {
    const cause = new Error("redirect count exceeded");
    expect(describeError(new TypeError("fetch failed", { cause }))).toBe(
      "fetch failed (redirect count exceeded)",
    );
  });

  it("leaves other errors as they are", () => {
    expect(describeError(new Error("HTTP 503"))).toBe("HTTP 503");
    expect(describeError(new Error("a: b", { cause: new Error("b") }))).toBe("a: b");
    expect(describeError(new Error("a", { cause: "b" }))).toBe("a");
    expect(describeError("odd")).toBe("odd");
  });
});
