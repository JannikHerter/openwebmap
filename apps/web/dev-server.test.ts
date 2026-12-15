import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  assertOwnDevServer,
  CHECKOUT_PATH,
  checkoutRoot,
  devPortFor,
  previewPortFor,
} from "./dev-server.ts";

describe("devPortFor", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-dev-port-"));
  const main = join(dir, "main");
  const worktreeA = join(dir, "worktree-a");
  const worktreeB = join(dir, "worktree-b");
  mkdirSync(join(main, ".git"), { recursive: true });
  for (const w of [worktreeA, worktreeB]) {
    mkdirSync(w);
    writeFileSync(join(w, ".git"), `gitdir: ${main}/.git/worktrees/x\n`);
  }
  afterAll(() => rmSync(dir, { recursive: true }));

  it("keeps 5173 for the main checkout (and anything that isn't a worktree)", () => {
    expect(devPortFor(main, undefined)).toBe(5173);
    expect(devPortFor(join(dir, "no-git"), undefined)).toBe(5173);
  });

  it("gives a worktree a port from its path, the same every time", () => {
    for (const w of [worktreeA, worktreeB]) {
      const port = devPortFor(w, undefined);
      expect(port).toBeGreaterThanOrEqual(15200);
      expect(port).toBeLessThan(16000);
      expect(devPortFor(w, undefined)).toBe(port);
    }
  });

  it("gives vite preview 4173 in the main checkout, the dev port + 1000 in a worktree", () => {
    expect(previewPortFor(main)).toBe(4173);
    expect(previewPortFor(worktreeA)).toBe(devPortFor(worktreeA, undefined) + 1000);
  });

  it("takes OWM_WEB_PORT over both", () => {
    expect(devPortFor(main, "5200")).toBe(5200);
    expect(devPortFor(worktreeA, "5200")).toBe(5200);
    expect(() => devPortFor(main, "abc")).toThrow(/OWM_WEB_PORT/);
    expect(() => devPortFor(main, "70000")).toThrow(/OWM_WEB_PORT/);
  });
});

describe("assertOwnDevServer", () => {
  let answer: { type: string; body: string } = { type: "text/html", body: "" };
  const server: Server = createServer((req, res) => {
    if (req.url !== CHECKOUT_PATH) return res.writeHead(404).end();
    res.setHeader("content-type", answer.type);
    res.end(answer.body);
  });
  const url = new Promise<string>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    }),
  );
  afterAll(() => new Promise((resolve) => server.close(resolve)));
  const serve = (type: string, body: unknown) => {
    answer = { type, body: typeof body === "string" ? body : JSON.stringify(body) };
  };

  it("accepts this checkout's dev server", async () => {
    serve("application/json", { root: checkoutRoot });
    await expect(assertOwnDevServer(await url)).resolves.toBeUndefined();
  });

  it("rejects a static bundle left running across edits in the same checkout", async () => {
    serve("application/json", { root: checkoutRoot, bundle: "before" });
    await expect(assertOwnDevServer(await url, () => "before")).resolves.toBeUndefined();
    await expect(assertOwnDevServer(await url, () => "after")).rejects.toThrow(
      "different test bundle",
    );
    await expect(assertOwnDevServer(await url)).rejects.toThrow("different test bundle");
  });

  it("refuses another checkout's dev server", async () => {
    serve("application/json", { root: "/somewhere/else" });
    await expect(assertOwnDevServer(await url)).rejects.toThrow(/\/somewhere\/else/);
  });

  it("refuses a server that doesn't say, and no server at all", async () => {
    serve("text/html", "<!doctype html>"); // e.g. an old dev server's app fallback
    await expect(assertOwnDevServer(await url)).rejects.toThrow(/doesn't say/);
    await expect(assertOwnDevServer("http://127.0.0.1:1/")).rejects.toThrow(/Nothing answers/);
  });
});
